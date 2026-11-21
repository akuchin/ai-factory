import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { fileURLToPath } from 'node:url';
import { MODEL_TIERS } from '@ai-factory/shared';
import { z } from 'zod';
import { authEnvNames, type GitHubAuth } from './github/auth';
import {
  agentErrors,
  authErrors,
  databaseUrlErrors,
  environmentErrors,
  placeErrors,
  processSettings,
  resolveRepositories,
  runnerErrors,
  secretEnvNames,
} from './config-rules';
import { errorMessage } from './util';
import { mergeLayers } from './merge';
import { isReservedTopDir, SecretName } from './names';
import { agentLayer } from './pipeline/load';
import { PipelineLayer, PipelineLimits } from './pipeline/schema';

export const DEFAULTS_PATH = fileURLToPath(new URL('../factory.defaults.yaml', import.meta.url));
const RepoName = z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/, 'use the form owner/name');
const EnvName = z.string().regex(/^[A-Z_][A-Z0-9_]*$/, 'use the name of an environment variable');
const GitAuthor = z.object({ name: z.string().min(1), email: z.string().email() });
/** A folder name in /work/repo. Not ".", "..", ".git", or a folder that the agents must not change. */
export const WithPath = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'use one folder name')
  .refine((p) => p !== '.git' && !isReservedTopDir(p), 'this folder name is reserved');
const AppName = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'use lowercase letters, digits, and dashes');
/** A second repository of a task: "owner/name", or an object with the folder and the GitHub access. */
const WithRepo = z.union([
  RepoName.transform((repo) => ({ repo, path: undefined, tokenEnv: undefined, app: undefined })),
  z
    .object({ repo: RepoName, path: WithPath.optional(), tokenEnv: EnvName.optional(), app: AppName.optional() })
    .strict(),
]);

/**
 * The user "agent" must be able to write the folder.
 * Not in /work: the files must not go into the repository, the input, or the output.
 */
const SecretPath = z
  .string()
  .regex(/^\/[A-Za-z0-9._/-]+$/, 'use an absolute path with letters, digits, ".", "_", "-", and "/"')
  .refine((p) => !p.split('/').includes('..') && !p.endsWith('/'), 'use the path of a file')
  .refine((p) => p !== '/work' && !p.startsWith('/work/'), 'the folder /work belongs to the factory');

export const AGENT_IDS = ['simulated', 'claude-code', 'copilot-cli'] as const;
export type AgentId = (typeof AGENT_IDS)[number];
const AgentIdSchema = z.enum(AGENT_IDS);

const ModelMap = z.record(
  z.enum(MODEL_TIERS),
  z.string().regex(/^[A-Za-z0-9._:[\]-]+$/, 'use a model alias or a model name'),
);

const AzureVmPower = z
  .object({
    provider: z.literal('azure-vm'),
    resourceGroup: z.string().min(1),
    vm: z.string().min(1),
    idleMinutes: z.number().int().min(1),
    pollSeconds: z.number().positive(),
    startMinutes: z.number().positive(),
    stopMinutes: z.number().positive(),
  })
  .strict();
// A later provider (aws-ec2) is one more member of this array.
const PowerSchema = z.discriminatedUnion('provider', [AzureVmPower]);
export type PowerConfig = z.infer<typeof PowerSchema>;

/** The event log hides the values of these variables. */
export const AZURE_ENV = [
  'AZURE_TENANT_ID',
  'AZURE_CLIENT_ID',
  'AZURE_CLIENT_SECRET',
  'AZURE_SUBSCRIPTION_ID',
] as const;
// The login with no AZURE_CLIENT_SECRET. The values are not secret, and the subject "ai-factory" would hide parts of the log.
export const AZURE_FEDERATION_ENV = [
  'AZURE_FEDERATION_ISSUER',
  'AZURE_FEDERATION_SUBJECT',
  'AZURE_FEDERATION_KEY_FILE',
] as const;

const RoleName = z.string().min(1);
const Roles = z.union([RoleName.transform((r) => [r]), z.array(RoleName)]);
// A string is one top-level claim name (it can contain dots). A list is a path through nested objects.
const ClaimPlace = z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]);
const AuthProvider = z
  .object({
    // The id goes into a URL path. "none" is the id of the user of the mode with no login.
    id: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]*$/, 'use lowercase letters, digits, and dashes')
      .refine((id) => id !== 'none', 'the id "none" is reserved'),
    name: z.string().min(1),
    issuer: z.string().url(),
    clientId: z.string().min(1),
    clientSecretEnv: EnvName,
    rolesClaims: z.array(ClaimPlace).min(1),
  })
  .strict();

// apps/factory/factory.defaults.yaml gives the default values and tells about each key.
const AgentSettings = z
  .object({
    models: ModelMap,
    /** The first variable that is set goes to the container. */
    credentialEnv: z.array(EnvName).min(1),
    /** The image when the repository has no environment. */
    image: z.string().min(1),
  })
  // strict: the old key "model" gives a clear error, not a silent change of the model.
  .strict();

const FileSchema = z.object({
  publicUrl: z.string().url(),
  /** No provider: the mode "none", one user with all rights. */
  authProviders: z.array(AuthProvider),
  /** Roles with all rights on all repositories. */
  admins: Roles,
  gitAuthor: GitAuthor,
  pollIntervalSeconds: z.number().int().min(5),
  checkIntervalSeconds: z.number().int().min(30),
  agent: AgentIdSchema,
  claude: AgentSettings,
  copilot: AgentSettings,
  github: z
    .object({
      write: z.boolean(),
      apps: z.record(AppName, z.object({ appIdEnv: EnvName, privateKeyEnv: EnvName }).strict()),
    })
    .strict(),
  secrets: z.record(
    SecretName,
    z.union([z.object({ file: z.string().min(1) }).strict(), z.object({ env: EnvName }).strict()]),
  ),
  environments: z.record(
    z.string().regex(/^[a-z0-9-]+$/),
    z
      .object({
        image: z.string().min(1),
        volumes: z.array(
          z.object({ name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/), path: z.string().startsWith('/') }),
        ),
        /** Secret files: the factory copies them to these paths in the container (permissions 600, user "agent"). */
        files: z.array(z.object({ secret: SecretName, path: SecretPath }).strict()),
        /** Environment variables of the container: the name of the variable and the name of the secret. */
        env: z.record(EnvName, SecretName),
        /** The sidecar is privileged. See "Docker in a run" in docs/DECISIONS.md. */
        docker: z.boolean(),
      })
      .strict(),
  ),
  simulation: z.object({ stepSeconds: z.number().min(1) }).strict(),
  epicPlan: z.object({ maxStories: z.number().int().min(1) }).strict(),
  settingsHistory: z.number().int().min(0),
  reports: z.object({ defaultFrom: z.string().min(1) }).strict(),
  translation: z
    .object({
      level: z.enum(MODEL_TIERS),
      glossary: z.array(z.string().min(1)),
      maxCostUsd: z.number().positive(),
      maxSeconds: z.number().int().positive(),
    })
    .strict(),
  pipeline: PipelineLayer,
  pipelineLimits: PipelineLimits,
  repositories: z
    .array(
      z
        .object({
          repo: RepoName,
          /** Set one of the two: a variable with a fine-grained token, or the name of an App in github.apps. */
          tokenEnv: EnvName.optional(),
          app: AppName.optional(),
          label: z.string().min(1),
          /** The runner labels of the repository. A run uses only a runner that has all of them (docs/DECISIONS.md, "Runners"). */
          runsOn: z.array(z.string().min(1)),
          /** The name of an environment template. Empty: the image of the agent. */
          environment: z.string().optional(),
          /** The Git author of the commits in this repository. Empty: gitAuthor of the factory. */
          gitAuthor: GitAuthor.optional(),
          /**
           * The agent of the steps of this repository. Empty: "agent" of the factory.
           * A step in pipeline.yaml can set its own agent.
           */
          agent: AgentIdSchema.optional(),
          /**
           * More repositories of the task. Each one is a checkout in /work/repo/<path>, on the same task branch.
           * The agent can change them. The factory opens a PR in each repository that has new commits.
           */
          with: z.array(WithRepo),
          /** Role names. An approver is also a viewer. */
          access: z.object({ viewers: Roles, approvers: Roles }).strict(),
          /** A layer over "pipeline" of the factory and under .ai-factory/pipeline.yaml. */
          pipeline: PipelineLayer.optional(),
          /** pipelineLimits of the factory with the values of the repository over it. */
          pipelineLimits: PipelineLimits,
        })
        // strict: an old key such as epicLabel must fail with a message, not vanish.
        .strict(),
    )
    .min(1, 'add at least one repository'),
  runners: z
    .array(
      z.object({
        name: z.string().regex(/^[a-z0-9-]+$/),
        type: z.enum(['simulated', 'docker']),
        host: z.string(),
        slots: z.number().int().min(1),
        labels: z.array(z.string().min(1)),
        pull: z.enum(['always', 'missing', 'never']),
        power: PowerSchema.optional(),
      }),
    )
    .min(1),
  temporal: z.object({ namespace: z.string(), taskQueue: z.string(), uiUrl: z.string().url() }).strict(),
});

/** The values of each item of a list or a map. Each value is a layer under the item. */
const ItemDefaults = z
  .object({
    repository: z.record(z.string(), z.unknown()),
    environment: z.record(z.string(), z.unknown()),
    runner: z.record(z.string(), z.unknown()),
    power: z.record(z.string(), z.unknown()),
  })
  .strict();

export type FileConfig = z.infer<typeof FileSchema>;

export interface WithRepoConfig {
  repo: string;
  /** The folder in /work/repo. Default: the name of the repository. */
  path: string;
  /** Default: the access of the main repository. */
  auth: GitHubAuth;
}

export type RepoConfig = Omit<FileConfig['repositories'][number], 'with' | 'tokenEnv' | 'app'> & {
  auth: GitHubAuth;
  with: WithRepoConfig[];
};

export interface Config extends Omit<FileConfig, 'repositories'> {
  repositories: RepoConfig[];
  databaseUrl: string;
  temporalAddress: string;
  listenHost: string;
  listenPort: number;
  dataDir: string;
  dashboardDir: string;
  /** The 64 hexadecimal characters of the key of the session cookie. Only the mode "oidc" has it. */
  sessionKey: string | null;
  /** The event log hides their values. The values of secret files are added at each run. */
  secretEnvNames: string[];
}

/** The agent of the steps of a repository that pipeline.yaml does not change. */
export function agentFor(config: Pick<Config, 'agent'>, repo: Pick<RepoConfig, 'agent'>): string {
  return repo.agent ?? config.agent;
}

function readYaml(path: string): unknown {
  try {
    return parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`Cannot read the configuration file ${path}: ${errorMessage(err)}`);
  }
}

const asList = (v: unknown): unknown[] | null => (Array.isArray(v) ? v : null);
const asMap = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

export interface ConfigError {
  /** The path of the value in the file, joined with ".". Empty: the whole file or the environment. */
  key: string;
  message: string;
}

const issueKey = (path: PropertyKey[]) => path.map(String).join('.');
const REMOVED_KEYS: Record<string, string> = {
  epicLabel: '`epicLabel` was removed: the label `factory` starts each task, and `epic.autoSplit` makes an epic.',
};

const NOT_SET = (iss: { code: string; input?: unknown; keys?: string[] }) => {
  if (iss.code === 'invalid_type' && iss.input == null) return 'set this value in factory.yaml';
  // A strict schema says only "unrecognized key". The operator needs to know what replaces the setting.
  if (iss.code === 'unrecognized_keys') {
    const key = iss.keys?.find((k) => k in REMOVED_KEYS);
    if (key) return REMOVED_KEYS[key];
  }
  return undefined;
};

/** A list or a map that is not correct stays as it is: the schema then tells about it. */
function withItemDefaults(raw: unknown): { value: unknown } | { errors: ConfigError[] } {
  const all = asMap(raw);
  if (!all) return { value: raw };
  const { defaults, ...rest } = all;
  const d = ItemDefaults.safeParse(defaults);
  if (!d.success) {
    return { errors: d.error.issues.map((i) => ({ key: issueKey(['defaults', ...i.path]), message: i.message })) };
  }
  const repositories = asList(rest.repositories)?.map((r) => {
    const repo = mergeLayers(d.data.repository, r);
    const own = asMap(repo)?.pipelineLimits;
    return asMap(repo) ? { ...asMap(repo), pipelineLimits: mergeLayers(rest.pipelineLimits, own) } : repo;
  });
  const environments = asMap(rest.environments);
  const runners = asList(rest.runners)?.map((r) => {
    const runner = asMap(mergeLayers(d.data.runner, r));
    return runner?.power ? { ...runner, power: mergeLayers(d.data.power, runner.power) } : (runner ?? r);
  });
  return {
    value: {
      ...rest,
      ...(repositories ? { repositories } : {}),
      ...(environments
        ? {
            environments: Object.fromEntries(
              Object.entries(environments).map(([k, e]) => [k, mergeLayers(d.data.environment, e)]),
            ),
          }
        : {}),
      ...(runners ? { runners } : {}),
    },
  };
}

/**
 * The pipeline layers of a repository under .ai-factory/pipeline.yaml. The agent of a step: the step in a later
 * layer, else "agent" of the repository, else the step in "pipeline" of the factory, else "agent" of the factory.
 */
export function pipelineLayers(
  config: Pick<Config, 'agent' | 'pipeline'>,
  repo: Pick<RepoConfig, 'agent' | 'pipeline'>,
): PipelineLayer[] {
  return [
    agentLayer(config.agent),
    config.pipeline,
    ...(repo.agent ? [agentLayer(repo.agent)] : []),
    ...(repo.pipeline ? [repo.pipeline] : []),
  ];
}

/** These parts of the factory are made one time at the start. A change of the file reaches them at the next start. */
export const RESTART_KEYS = ['runners', 'authProviders', 'temporal', 'publicUrl', 'simulation'] as const;

/** The keys of the file that Config has, in the sequence of the schema. */
export const SETTING_KEYS = Object.keys(FileSchema.shape) as (keyof FileConfig)[];

export { agentErrors } from './config-rules';

/** Names only, never values. */
export function missingEnvNames(config: Config, env: NodeJS.ProcessEnv): string[] {
  const names = [
    ...config.repositories.flatMap((r) => [r.auth, ...r.with.map((w) => w.auth)]).flatMap((a) => authEnvNames(a)),
    ...Object.values(config.github.apps).flatMap((a) => [a.appIdEnv, a.privateKeyEnv]),
    ...Object.values(config.secrets).flatMap((s) => ('env' in s ? [s.env] : [])),
  ];
  return [...new Set(names)].filter((n) => !env[n]).sort();
}

type ParsedConfig = { ok: true; config: Config } | { ok: false; errors: ConfigError[] };

function parseLayers(text: string): { data: FileConfig } | { errors: ConfigError[] } {
  let user: unknown;
  try {
    user = parse(text);
  } catch (err) {
    return { errors: [{ key: '', message: errorMessage(err) }] };
  }
  if (!asMap(user)) return { errors: [{ key: '', message: 'the file must be a map of settings.' }] };
  const layered = withItemDefaults(mergeLayers(readYaml(DEFAULTS_PATH), user));
  if ('errors' in layered) return { errors: layered.errors };
  const parsed = FileSchema.safeParse(layered.value, { error: NOT_SET });
  if (!parsed.success) {
    return { errors: parsed.error.issues.map((i) => ({ key: issueKey(i.path), message: i.message })) };
  }
  return { data: parsed.data };
}

/** The same steps as the start of the factory. It collects the errors of all the items. */
export function parseConfigText(text: string, env: NodeJS.ProcessEnv = process.env): ParsedConfig {
  const layers = parseLayers(text);
  if ('errors' in layers) return { ok: false, errors: layers.errors };
  const { data } = layers;
  const auth = authErrors(data, env);
  const resolved = resolveRepositories(data);
  const errors = [
    ...environmentErrors(data),
    ...auth.errors,
    ...resolved.errors,
    ...placeErrors(resolved.repositories),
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

/** Reads factory.defaults.yaml, factory.yaml over it, and the environment. Token values stay in the environment. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const path = resolve(env.FACTORY_CONFIG ?? 'factory.yaml');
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
