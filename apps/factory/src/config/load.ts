import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { asMap, mergeLayers } from '../merge';
import { errorMessage } from '../util';
import { resolveRepositories } from './repositories';
import {
  agentConfigErrors,
  agentErrors,
  authErrors,
  commitMessageErrors,
  databaseUrlErrors,
  environmentErrors,
  mcpErrors,
  openAccessErrors,
  placeErrors,
  processSettings,
  runnerErrors,
  secretEnvNames,
} from './rules';
import {
  AGENT_SECTIONS,
  AGENT_SETTING_KEYS,
  type FileConfig,
  FileSchema,
  INHERITED_KEYS,
  ItemDefaults,
  SECTION_TYPES,
} from './schema';
import type { Config, ConfigError } from './types';

export const DEFAULTS_PATH = fileURLToPath(new URL('../../factory.defaults.yaml', import.meta.url));

function readYaml(path: string): unknown {
  try {
    return parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`Cannot read the configuration file ${path}: ${errorMessage(err)}`);
  }
}

const asList = (v: unknown): unknown[] | null => (Array.isArray(v) ? v : null);
const issueKey = (path: PropertyKey[]) => path.map(String).join('.');
const REMOVED_KEYS: Record<string, string> = {
  epicLabel: '`epicLabel` was removed: the label `factory` starts each task, and `epic.autoSplit` makes an epic.',
};

const NOT_SET = (iss: { code: string; input?: unknown; keys?: string[] }) => {
  if (iss.code === 'invalid_type' && iss.input == null) return 'set this value in factory.yaml';
  if (iss.code === 'unrecognized_keys') {
    const key = iss.keys?.find((k) => k in REMOVED_KEYS);
    if (key) return REMOVED_KEYS[key];
  }
  return undefined;
};

function agentSections(rest: Record<string, unknown>): { value: Record<string, unknown> } | { errors: ConfigError[] } {
  const errors: ConfigError[] = [];
  const value: Record<string, unknown> = {};
  for (const section of AGENT_SECTIONS) {
    const map = asMap(rest[section]);
    if (!map) continue;
    const builtin = SECTION_TYPES[section];
    if (AGENT_SETTING_KEYS.some((k) => k in map)) {
      errors.push({ key: section, message: `move the settings to \`${section}.${builtin}\`` });
      continue;
    }
    const base = asMap(map[builtin]) ?? {};
    const inherited = Object.fromEntries(INHERITED_KEYS.filter((k) => k in base).map((k) => [k, base[k]]));
    value[section] = Object.fromEntries(
      Object.entries(map).map(([name, a]) => [name, name === builtin ? a : mergeLayers(inherited, a)]),
    );
  }
  return errors.length > 0 ? { errors } : { value };
}

function withItemDefaults(raw: unknown): { value: unknown } | { errors: ConfigError[] } {
  const all = asMap(raw);
  if (!all) return { value: raw };
  const { defaults, ...rest } = all;
  const d = ItemDefaults.safeParse(defaults);
  if (!d.success) {
    return { errors: d.error.issues.map((i) => ({ key: issueKey(['defaults', ...i.path]), message: i.message })) };
  }
  const { jira: jiraDefaults, ...repositoryDefaults } = d.data.repository;
  const repositories = asList(rest.repositories)?.map((r) => {
    const repo = mergeLayers(repositoryDefaults, asMap(r)?.jira === undefined ? undefined : { jira: jiraDefaults }, r);
    const own = asMap(repo)?.pipelineLimits;
    return asMap(repo) ? { ...asMap(repo), pipelineLimits: mergeLayers(rest.pipelineLimits, own) } : repo;
  });
  const authProviders = asList(rest.authProviders)?.map((p) => mergeLayers(d.data.authProvider, p));
  const notifications = asMap(rest.notifications);
  const email = asMap(notifications?.email);
  const withSmtp =
    notifications && email
      ? { notifications: { ...notifications, email: { ...email, smtp: mergeLayers(d.data.smtp, email.smtp) } } }
      : {};
  const sections = agentSections(rest);
  if ('errors' in sections) return sections;
  const environments = asMap(rest.environments);
  const runners = asList(rest.runners)?.map((r) => {
    const runner = asMap(mergeLayers(d.data.runner, r));
    return runner?.power ? { ...runner, power: mergeLayers(d.data.power, runner.power) } : (runner ?? r);
  });
  return {
    value: {
      ...rest,
      ...sections.value,
      ...(repositories ? { repositories } : {}),
      ...(environments
        ? {
            environments: Object.fromEntries(
              Object.entries(environments).map(([k, e]) => [k, mergeLayers(d.data.environment, e)]),
            ),
          }
        : {}),
      ...(runners ? { runners } : {}),
      ...(authProviders ? { authProviders } : {}),
      ...withSmtp,
    },
  };
}

type ParsedConfig = { ok: true; config: Config } | { ok: false; errors: ConfigError[] };

function removedMcpKeyErrors(value: unknown): ConfigError[] {
  return Object.entries(asMap(asMap(value)?.mcpServers) ?? {})
    .filter(([, server]) => 'readOnly' in (asMap(server) ?? {}))
    .map(([name]) => ({
      key: issueKey(['mcpServers', name]),
      message: '`readOnly` was removed: delete it, and limit the server with `tools` and a read-only token.',
    }));
}

function renamedKeyErrors(user: Record<string, unknown>): ConfigError[] {
  if (!('issueImages' in user)) return [];
  const message = '`issueImages` was renamed to `issueAttachments`, and `maxImageMb` to `maxFileMb`.';
  return [{ key: 'issueImages', message }];
}

function storageErrors(user: Record<string, unknown>): ConfigError[] {
  if (asMap(user.runLogs)?.store !== 'azure-blob' || !('storage' in user)) return [];
  const message =
    'Do not set `storage` together with `runLogs.store: azure-blob`: delete `runLogs`, and use `storage`.';
  return [{ key: 'storage', message }];
}

function withOldRunLogs(data: FileConfig): FileConfig {
  const { store, azureBlob } = data.runLogs;
  return store === 'azure-blob' && azureBlob ? { ...data, storage: { type: 'azure-blob', azureBlob } } : data;
}

function parseLayers(text: string): { data: FileConfig } | { errors: ConfigError[] } {
  let user: unknown;
  try {
    user = parse(text);
  } catch (err) {
    return { errors: [{ key: '', message: errorMessage(err) }] };
  }
  const map = asMap(user);
  if (!map) return { errors: [{ key: '', message: 'the file must be a map of settings.' }] };
  const renamed = [...renamedKeyErrors(map), ...storageErrors(map)];
  if (renamed.length > 0) return { errors: renamed };
  const layered = withItemDefaults(mergeLayers(readYaml(DEFAULTS_PATH), user));
  if ('errors' in layered) return { errors: layered.errors };
  const removed = removedMcpKeyErrors(layered.value);
  if (removed.length > 0) return { errors: removed };
  const parsed = FileSchema.safeParse(layered.value, { error: NOT_SET });
  if (!parsed.success) {
    return { errors: parsed.error.issues.map((i) => ({ key: issueKey(i.path), message: i.message })) };
  }
  return { data: withOldRunLogs(parsed.data) };
}

export function resolvedRepositoryItems(text: string): unknown[] {
  const layered = withItemDefaults(mergeLayers(readYaml(DEFAULTS_PATH), parse(text)));
  return 'value' in layered ? (asList(asMap(layered.value)?.repositories) ?? []) : [];
}

export function parseConfigText(text: string, env: NodeJS.ProcessEnv = process.env): ParsedConfig {
  const layers = parseLayers(text);
  if ('errors' in layers) return { ok: false, errors: layers.errors };
  const { data } = layers;
  const auth = authErrors(data, env);
  const resolved = resolveRepositories(data);
  const errors = [
    ...environmentErrors(data),
    ...mcpErrors(data),
    ...commitMessageErrors(data),
    ...auth.errors,
    ...openAccessErrors(data),
    ...resolved.errors,
    ...placeErrors(resolved.repositories),
    ...agentConfigErrors(data),
    ...agentErrors(data),
    ...runnerErrors(data),
    ...databaseUrlErrors(env),
  ];
  if (errors.length > 0) return { ok: false, errors };
  const repositories = resolved.repositories.map((r) => r.repo);
  const config = {
    ...data,
    repositories,
    ...processSettings(env),
    sessionKey: auth.sessionKey,
    secretEnvNames: secretEnvNames(data, repositories, auth.sessionKey),
  };
  return { ok: true, config };
}

function formatConfigErrors(path: string, errors: ConfigError[]): string {
  const lines = errors.map((e) => (e.key ? `${e.key}: ${e.message}` : e.message));
  return `The configuration file ${path} is not correct:\n${lines.join('\n')}`;
}

export function configFilePath(env: NodeJS.ProcessEnv): string {
  return resolve(env.FACTORY_CONFIG ?? 'factory.yaml');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const path = configFilePath(env);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read the configuration file ${path}: ${errorMessage(err)}`);
  }
  const result = parseConfigText(text, env);
  if (!result.ok) throw new Error(formatConfigErrors(path, result.errors));
  return result.config;
}
