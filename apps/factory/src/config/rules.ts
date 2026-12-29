import { resolve } from 'node:path';
import { AGENT_CREDENTIAL_VARS, pairsOf, permittedAs } from '../agent/credentials';
import { patternGroups } from '../domain/commit-message';
import { TOOLS_DIR } from '../runner/types';
import {
  AGENT_SECTIONS,
  AWS_ENV,
  AZURE_ENV,
  AZURE_STORAGE_KEY_ENV,
  type FileConfig,
  SECRET_REF,
  SECTION_TYPES,
  SIMULATED_AGENT,
} from './schema';
import { agentNamesOf, agentsOf, configuredAgent, plainEnv, secretEnv, type stepAgents } from './select';
import type { Config, ConfigError, EnvironmentOverride, RepoConfig } from './types';

export function agentErrors(config: {
  agent: string;
  repositories: { agent?: string }[];
  runners: { type: string }[];
  claude: Config['claude'];
  copilot: Config['copilot'];
  opencode: Config['opencode'];
}): ConfigError[] {
  if (config.runners.some((r) => r.type === 'docker')) return [];
  const message = (a: string) =>
    `the agent "${a}" needs a runner of the type "docker". Restart the factory to add one.`;
  const needsDocker = (a: string) => configuredAgent(config, a) !== undefined;
  return [
    ...(needsDocker(config.agent) ? [{ key: 'agent', message: message(config.agent) }] : []),
    ...config.repositories.flatMap((r, i) =>
      r.agent && needsDocker(r.agent) ? [{ key: `repositories.${i}.agent`, message: message(r.agent) }] : [],
    ),
  ];
}

export function agentConfigErrors(data: FileConfig): ConfigError[] {
  const errors: ConfigError[] = [];
  const seen = new Map<string, string>();
  for (const section of AGENT_SECTIONS) {
    for (const [name, settings] of Object.entries(data[section])) {
      const key = `${section}.${name}`;
      const other = seen.get(name);
      if (name === SIMULATED_AGENT) errors.push({ key, message: `the name "${SIMULATED_AGENT}" is reserved` });
      else if (other) errors.push({ key, message: `the name "${name}" is also in "${other}": use a name once` });
      seen.set(name, section);
      const type = SECTION_TYPES[section];
      const accepted = permittedAs(type);
      pairsOf(type, settings.credentialEnv).forEach((p, i) => {
        if (accepted && !accepted(p.as)) {
          errors.push({
            key: `${key}.credentialEnv.${i}`,
            message: `"${p.as}" is not accepted for ${type}. ${acceptedText(type)}`,
          });
        }
      });
    }
  }
  const names = agentNamesOf(data);
  const unknown = (key: string, name: string | undefined) =>
    name !== undefined && !names.includes(name)
      ? [{ key, message: `the agent "${name}" is not configured. Use one of: ${names.join(', ')}` }]
      : [];
  const layers = (key: string, layer: Parameters<typeof stepAgents>[0]) =>
    Object.entries(layer?.steps ?? {}).flatMap(([step, s]) => unknown(`${key}.steps.${step}.agent`, s?.agent));
  return [
    ...errors,
    ...unknown('agent', data.agent),
    ...layers('pipeline', data.pipeline),
    ...data.repositories.flatMap((r, i) => [
      ...unknown(`repositories.${i}.agent`, r.agent),
      ...layers(`repositories.${i}.pipeline`, r.pipeline),
    ]),
  ];
}

function acceptedText(type: string): string {
  if (type === 'claude-code') return 'Use CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY.';
  if (type === 'copilot-cli') return 'Use COPILOT_GITHUB_TOKEN.';
  return 'Use a name that ends with _API_KEY.';
}

function agentCredentialNames(data: Pick<Config, 'claude' | 'copilot' | 'opencode'>): string[] {
  return agentsOf(data).flatMap((a) => pairsOf(a.type, a.settings.credentialEnv).flatMap((p) => [p.env, p.as]));
}

const RUNNER_VARS = new Set(['DOCKER_HOST', 'TESTCONTAINERS_HOST_OVERRIDE']);

function reservedEnvNames(data: FileConfig): Set<string> {
  return new Set(['HOME', 'PATH', 'USER', ...AGENT_CREDENTIAL_VARS, ...agentCredentialNames(data)]);
}

const forbiddenVar = (reserved: Set<string>, v: string) =>
  reserved.has(v) || v.startsWith('FACTORY_') || v.startsWith('MISE_') || RUNNER_VARS.has(v);

export function overrideErrors(data: FileConfig, repo: string, name: string, override: EnvironmentOverride): string[] {
  const template = data.environments[name];
  if (!template) return [];
  const reserved = reservedEnvNames(data);
  const secretVars = secretEnv(template.env);
  const errors: string[] = [];
  for (const v of Object.keys(override.env)) {
    if (forbiddenVar(reserved, v)) errors.push(`${repo} must not set the variable ${v}.`);
    else if (secretVars[v])
      errors.push(`${repo} must not change the variable ${v}: it is a secret of the environment "${name}".`);
  }
  return errors;
}

export function environmentErrors(data: FileConfig): ConfigError[] {
  const errors: ConfigError[] = [];
  const fail = (key: string, message: string) => void errors.push({ key, message });
  const reserved = reservedEnvNames(data);
  for (const [name, e] of Object.entries(data.environments)) {
    const key = `environments.${name}`;
    if ((e.image === undefined) === (e.dockerfile === undefined))
      fail(key, `the environment "${name}" must have exactly one of "image" and "dockerfile".`);
    if (e.dockerfile !== undefined && !e.dockerfile.trim())
      fail(key, `the environment "${name}" has an empty "dockerfile".`);
    if (e.dockerfile !== undefined && (name.startsWith('-') || name.endsWith('-')))
      fail(key, `the environment "${name}" has a "dockerfile", so its name must not start or end with "-".`);
    for (const secret of [...e.files.map((f) => f.secret), ...Object.values(secretEnv(e.env))]) {
      if (!data.secrets[secret])
        fail(key, `the environment "${name}" uses the secret "${secret}", but "secrets" has no such secret.`);
    }
    const paths = e.files.map((f) => f.path);
    const dupPath = paths.find((p, i) => paths.indexOf(p) !== i);
    if (dupPath) fail(key, `the environment "${name}" has two secret files with the path ${dupPath}.`);
    for (const v of Object.keys(e.env)) {
      if (forbiddenVar(reserved, v)) fail(key, `the environment "${name}" must not set the variable ${v}.`);
    }
    for (const [v, value] of Object.entries(plainEnv(e.env))) {
      if (data.secrets[value])
        fail(
          key,
          `the variable ${v} of the environment "${name}" is "${value}", the name of a secret. ` +
            `For the secret, write ${v}: { secret: ${value} }.`,
        );
    }
    if (e.volumes.some((v) => v.name === data.toolcache.volume))
      fail(key, `the environment "${name}" must not mount the tool cache volume ${data.toolcache.volume}.`);
    const clash = e.volumes.find((v) => v.path === TOOLS_DIR || v.path.startsWith(`${TOOLS_DIR}/`));
    if (clash)
      fail(
        key,
        `a volume of the environment "${name}" must not use the path ${clash.path}: the tools of the run are there.`,
      );
  }
  return errors;
}

export function mcpErrors(data: FileConfig): ConfigError[] {
  const errors: ConfigError[] = [];
  const fail = (key: string, message: string) => void errors.push({ key, message });
  const reserved = reservedEnvNames(data);
  for (const [name, server] of Object.entries(data.mcpServers)) {
    const key = `mcpServers.${name}`;
    const values = 'command' in server ? server.env : server.headers;
    const field = 'command' in server ? 'env' : 'headers';
    for (const [k, v] of Object.entries(values ?? {})) {
      if (v.replace(SECRET_REF, '').includes('${secret:')) {
        fail(key, `the MCP server "${name}" has ${field} ${k} with a "\${secret:" that is not a correct reference.`);
      }
      for (const m of v.matchAll(SECRET_REF)) {
        const secret = m[1] ?? '';
        if (!data.secrets[secret])
          fail(
            key,
            `the MCP server "${name}" uses the secret "${secret}" in ${field} ${k}, but "secrets" has no such secret.`,
          );
      }
    }
    if ('command' in server) {
      for (const v of Object.keys(server.env ?? {})) {
        if (reserved.has(v) || v.startsWith('FACTORY_'))
          fail(key, `the MCP server "${name}" must not set the variable ${v}.`);
      }
    }
  }
  data.repositories.forEach((r, i) => {
    for (const m of r.mcp ?? []) {
      if (!data.mcpServers[m])
        fail(`repositories.${i}.mcp`, `${r.repo} grants the MCP server "${m}", but mcpServers has no such server.`);
    }
  });
  for (const [step, s] of Object.entries(data.pipeline.steps ?? {})) {
    if (s?.mcp !== undefined)
      fail(
        'pipeline',
        `steps.${step}.mcp is permitted only in repositories[].pipeline and in .ai-factory/pipeline.yaml.`,
      );
  }
  return errors;
}

export function authErrors(
  data: FileConfig,
  env: NodeJS.ProcessEnv,
): { errors: ConfigError[]; sessionKey: string | null } {
  const errors: ConfigError[] = [];
  const fail = (key: string, message: string) => void errors.push({ key, message });
  const providerIds = data.authProviders.map((p) => p.id);
  const dupProvider = providerIds.find((id, i) => providerIds.indexOf(id) !== i);
  if (dupProvider) fail('authProviders', `two authProviders have the id "${dupProvider}".`);
  data.authProviders.forEach((p, i) => {
    if (p.flow === 'code' && !env[p.clientSecretEnv])
      fail(
        `authProviders.${i}.clientSecretEnv`,
        `the provider "${p.id}" needs the environment variable ${p.clientSecretEnv}, but it is not set.`,
      );
  });
  const sessionKey = data.authProviders.length > 0 ? (env.FACTORY_SESSION_KEY ?? '') : null;
  if (sessionKey !== null && !/^[0-9a-fA-F]{64}$/.test(sessionKey)) {
    fail(
      'authProviders',
      'authProviders needs the environment variable FACTORY_SESSION_KEY: 64 hexadecimal characters (32 bytes). ' +
        'Make a key with: openssl rand -hex 32',
    );
  }
  return { errors, sessionKey };
}

const LOOPBACK_HOSTS = new Set(['localhost', '[::1]']);

export function isLoopbackUrl(url: string): boolean {
  const host = new URL(url).hostname;
  return LOOPBACK_HOSTS.has(host) || host.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(host);
}

export function openAccessErrors(data: FileConfig): ConfigError[] {
  if (data.authProviders.length > 0 || isLoopbackUrl(data.publicUrl)) return [];
  return [
    {
      key: 'authProviders',
      message:
        `publicUrl ${data.publicUrl} is not a loopback address, so the factory needs a login. ` +
        'Add authProviders, or set publicUrl to http://localhost:<port> and open the dashboard through an SSH tunnel.',
    },
  ];
}

export function commitMessageErrors(data: FileConfig): ConfigError[] {
  return data.repositories.flatMap((r, i): ConfigError[] => {
    const { pattern } = r.commitMessage;
    if (pattern === undefined) return [];
    const key = `repositories[${i}].commitMessage.pattern`;
    try {
      return patternGroups(pattern) < 1
        ? [{ key, message: `${r.repo} has a pattern with no capture group. Group 1 is the task prefix.` }]
        : [];
    } catch (err) {
      return [{ key, message: `${r.repo} has a pattern that does not compile: ${(err as Error).message}` }];
    }
  });
}

export function placeErrors(repositories: { index: number; repo: RepoConfig }[]): ConfigError[] {
  const errors: ConfigError[] = [];
  const places = new Map<string, string>();
  for (const { index, repo: r } of repositories) {
    const prefix = r.branchPrefix;
    for (const [name, where] of [
      [r.repo, 'a repository'],
      ...r.with.map((w) => [w.repo, `in "with" of ${r.repo}`]),
    ] as [string, string][]) {
      const place = `${name.toLowerCase()} ${prefix}`;
      const first = places.get(place);
      if (first)
        errors.push({
          key: `repositories.${index}`,
          message: `${name} is ${first} and also ${where}. Both give the branches ${prefix}/<issue>. Set a different "branchPrefix" on one of them, or use the repository in one place only.`,
        });
      places.set(place, where);
    }
  }
  return errors;
}

export function runnerErrors(data: FileConfig): ConfigError[] {
  const errors: ConfigError[] = [];
  data.runners.forEach((r, i) => {
    if (r.power && r.type !== 'docker')
      errors.push({
        key: `runners.${i}.power`,
        message: `the runner "${r.name}" has "power", but only a runner of the type "docker" can have it.`,
      });
  });
  return errors;
}

export function databaseUrlErrors(env: NodeJS.ProcessEnv): ConfigError[] {
  return env.FACTORY_DATABASE_URL ? [] : [{ key: '', message: 'Set the environment variable FACTORY_DATABASE_URL.' }];
}

export function processSettings(
  env: NodeJS.ProcessEnv,
): Pick<Config, 'databaseUrl' | 'temporalAddress' | 'listenHost' | 'listenPort' | 'dataDir' | 'dashboardDir'> {
  return {
    databaseUrl: env.FACTORY_DATABASE_URL ?? '',
    temporalAddress: env.TEMPORAL_ADDRESS ?? 'localhost:7233',
    listenHost: env.FACTORY_LISTEN_HOST ?? '127.0.0.1',
    listenPort: Number(env.FACTORY_PORT ?? 8080),
    dataDir: resolve(env.FACTORY_DATA_DIR ?? 'data'),
    dashboardDir: resolve(env.FACTORY_DASHBOARD_DIR ?? '../dashboard/dist'),
  };
}

function smtpEnvNames(data: FileConfig): string[] {
  const smtp = data.notifications?.email?.smtp;
  return smtp?.userEnv && smtp.passwordEnv ? [smtp.userEnv, smtp.passwordEnv] : [];
}

export function secretEnvNames(data: FileConfig, repositories: RepoConfig[], sessionKey: string | null): string[] {
  return [
    ...new Set([
      ...repositories
        .flatMap((r) => [r.auth, ...r.with.map((w) => w.auth)])
        .map((a) => (a.kind === 'token' ? a.tokenEnv : a.privateKeyEnv)),
      ...AGENT_CREDENTIAL_VARS,
      ...agentCredentialNames(data),
      ...data.authProviders.flatMap((p) => (p.flow === 'code' ? [p.clientSecretEnv] : [])),
      ...smtpEnvNames(data),
      ...(sessionKey === null ? [] : ['FACTORY_SESSION_KEY']),
      ...Object.values(data.secrets).flatMap((s) => ('env' in s ? [s.env] : [])),
      AZURE_STORAGE_KEY_ENV,
      ...(data.storage.type === 'azure-blob' || data.runners.some((r) => r.power?.provider === 'azure-vm')
        ? AZURE_ENV
        : []),
      ...(data.storage.type === 's3' || data.runners.some((r) => r.power?.provider === 'aws-ec2') ? AWS_ENV : []),
    ]),
  ];
}
