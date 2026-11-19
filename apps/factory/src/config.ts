import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { fileURLToPath } from 'node:url';
import { MODEL_TIERS } from '@ai-factory/shared';
import { z } from 'zod';
import type { GitHubAuth } from './github/auth';
import { errorMessage } from './util';
import { AGENT_CREDENTIAL_VARS } from './agent/credentials';
import { mergeLayers } from './merge';
import { PROTECTED_TOP_DIRS, SecretName } from './names';
import { agentLayer, mergePipeline, PipelineError } from './pipeline/load';
import { overLimits, PipelineLayer, PipelineLimits } from './pipeline/schema';

export const DEFAULTS_PATH = fileURLToPath(new URL('../factory.defaults.yaml', import.meta.url));
const RepoName = z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/, 'use the form owner/name');
const EnvName = z.string().regex(/^[A-Z_][A-Z0-9_]*$/, 'use the name of an environment variable');
const GitAuthor = z.object({ name: z.string().min(1), email: z.string().email() });
/** A folder name in /work/repo. Not ".", "..", ".git", or a folder that the agents must not change. */
const WithPath = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'use one folder name')
  // Stricter than PROTECTED_DIRS: all of .github/ is reserved, not only .github/workflows/.
  .refine((p) => !['.git', ...PROTECTED_TOP_DIRS].includes(p), 'this folder name is reserved');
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

/** A list or a map that is not correct stays as it is: the schema then tells about it. */
function withItemDefaults(raw: unknown, path: string): unknown {
  const all = asMap(raw);
  if (!all) return raw;
  const { defaults, ...rest } = all;
  const d = ItemDefaults.safeParse(defaults);
  if (!d.success) throw new Error(`The configuration file ${path} is not correct:\n${z.prettifyError(d.error)}`);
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

const REMOVED_KEYS: Record<string, string> = {
  epicLabel: '`epicLabel` was removed: the label `factory` starts each task, and `epic.autoSplit` makes an epic.',
};

/** Reads factory.defaults.yaml, factory.yaml over it, and the environment. Token values stay in the environment. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const path = resolve(env.FACTORY_CONFIG ?? 'factory.yaml');
  const raw = mergeLayers(readYaml(DEFAULTS_PATH), readYaml(path));
  const parsed = FileSchema.safeParse(withItemDefaults(raw, path), {
    error: (iss) => {
      if (iss.code === 'invalid_type' && iss.input == null) return 'set this value in factory.yaml';
      // A strict schema says only "unrecognized key". The operator needs to know what replaces the setting.
      if (iss.code === 'unrecognized_keys') {
        const key = iss.keys.find((k) => k in REMOVED_KEYS);
        if (key) return REMOVED_KEYS[key];
      }
      return undefined;
    },
  });
  if (!parsed.success) {
    throw new Error(`The configuration file ${path} is not correct:\n${z.prettifyError(parsed.error)}`);
  }
  const bad = (text: string) => new Error(`The configuration file ${path} is not correct: ${text}`);
  // The variables of the factory itself must not change in the container.
  const reserved = new Set([
    'HOME',
    'PATH',
    'USER',
    ...AGENT_CREDENTIAL_VARS,
    ...parsed.data.claude.credentialEnv,
    ...parsed.data.copilot.credentialEnv,
  ]);
  for (const [name, e] of Object.entries(parsed.data.environments)) {
    for (const secret of [...e.files.map((f) => f.secret), ...Object.values(e.env)]) {
      if (!parsed.data.secrets[secret])
        throw bad(`the environment "${name}" uses the secret "${secret}", but "secrets" has no such secret.`);
    }
    const paths = e.files.map((f) => f.path);
    const dupPath = paths.find((p, i) => paths.indexOf(p) !== i);
    if (dupPath) throw bad(`the environment "${name}" has two secret files with the path ${dupPath}.`);
    for (const v of Object.keys(e.env)) {
      if (reserved.has(v) || v.startsWith('FACTORY_'))
        throw bad(`the environment "${name}" must not set the variable ${v}.`);
    }
  }
  const providerIds = parsed.data.authProviders.map((p) => p.id);
  const dupProvider = providerIds.find((id, i) => providerIds.indexOf(id) !== i);
  if (dupProvider) throw bad(`two authProviders have the id "${dupProvider}".`);
  for (const p of parsed.data.authProviders) {
    if (!env[p.clientSecretEnv])
      throw bad(`the provider "${p.id}" needs the environment variable ${p.clientSecretEnv}, but it is not set.`);
  }
  const sessionKey = parsed.data.authProviders.length > 0 ? (env.FACTORY_SESSION_KEY ?? '') : null;
  if (sessionKey !== null && !/^[0-9a-fA-F]{64}$/.test(sessionKey)) {
    throw new Error(
      'authProviders needs the environment variable FACTORY_SESSION_KEY: 64 hexadecimal characters (32 bytes). ' +
        'Make a key with: openssl rand -hex 32',
    );
  }
  const resolveAuth = (repo: string, a: { tokenEnv?: string; app?: string }): GitHubAuth | null => {
    if (a.tokenEnv && a.app) throw bad(`${repo} has "tokenEnv" and "app". Set only one.`);
    if (a.tokenEnv) return { kind: 'token', tokenEnv: a.tokenEnv };
    if (!a.app) return null;
    const app = parsed.data.github.apps[a.app];
    if (!app) throw bad(`${repo} uses the app "${a.app}", but github.apps has no such app.`);
    return { kind: 'app', app: a.app, ...app };
  };
  const repositories: RepoConfig[] = parsed.data.repositories.map(({ tokenEnv, app, ...r }) => {
    if (r.environment && !parsed.data.environments[r.environment]) {
      throw bad(`the environment "${r.environment}" of ${r.repo} does not exist.`);
    }
    const auth = resolveAuth(r.repo, { tokenEnv, app });
    if (!auth) throw bad(`${r.repo} has no GitHub access. Set "app" or "tokenEnv".`);
    const withRepos = r.with.map((w) => ({
      repo: w.repo,
      path: w.path ?? w.repo.split('/')[1] ?? '',
      auth: resolveAuth(w.repo, w) ?? auth,
    }));
    for (const w of withRepos) {
      if (w.repo === r.repo) throw bad(`${r.repo} is in its own "with" list.`);
      if (!WithPath.safeParse(w.path).success)
        throw bad(`the folder "${w.path}" of ${w.repo} is not correct. Set "path".`);
    }
    const dup = (key: 'repo' | 'path') => withRepos.find((w, i) => withRepos.findIndex((x) => x[key] === w[key]) !== i);
    const dupRepo = dup('repo');
    if (dupRepo) throw bad(`${dupRepo.repo} is two times in the "with" list of ${r.repo}.`);
    const dupPath = dup('path');
    if (dupPath) throw bad(`two repositories in the "with" list of ${r.repo} use the folder "${dupPath.path}".`);
    try {
      const over = overLimits(mergePipeline(pipelineLayers(parsed.data, r)), r.pipelineLimits);
      if (over.length) throw bad(`the pipeline of ${r.repo} is above pipelineLimits: ${over.join(', ')}.`);
    } catch (err) {
      if (err instanceof PipelineError) throw bad(`the pipeline of ${r.repo}: ${err.message}`);
      throw err;
    }
    return { ...r, auth, with: withRepos };
  });
  // The task branch is factory/<issue> in each repository of the task. Two places of one repository give
  // two tasks with the same branch, for example issue 5 of the main repository and issue 5 of the other one.
  const places = new Map<string, string>();
  for (const r of repositories) {
    for (const [name, where] of [
      [r.repo, 'a repository'],
      ...r.with.map((w) => [w.repo, `in "with" of ${r.repo}`]),
    ] as [string, string][]) {
      const first = places.get(name);
      if (first) throw bad(`${name} is ${first} and also ${where}. Use each repository in one place only.`);
      places.set(name, where);
    }
  }
  const realAgent = [parsed.data.agent, ...repositories.map((r) => r.agent)].find((a) => a && a !== 'simulated');
  if (realAgent && parsed.data.runners.every((r) => r.type !== 'docker')) {
    throw new Error(
      `The configuration file ${path} is not correct: the agent "${realAgent}" needs a runner of the type "docker".`,
    );
  }
  for (const r of parsed.data.runners) {
    if (r.power && r.type !== 'docker')
      throw bad(`the runner "${r.name}" has "power", but only a runner of the type "docker" can have it.`);
  }
  const databaseUrl = env.FACTORY_DATABASE_URL;
  if (!databaseUrl) throw new Error('Set the environment variable FACTORY_DATABASE_URL.');

  return {
    ...parsed.data,
    repositories,
    databaseUrl,
    temporalAddress: env.TEMPORAL_ADDRESS ?? 'localhost:7233',
    listenHost: env.FACTORY_LISTEN_HOST ?? '127.0.0.1',
    listenPort: Number(env.FACTORY_PORT ?? 8080),
    dataDir: resolve(env.FACTORY_DATA_DIR ?? 'data'),
    dashboardDir: resolve(env.FACTORY_DASHBOARD_DIR ?? '../dashboard/dist'),
    sessionKey,
    secretEnvNames: [
      ...new Set([
        // The App ID is not a secret. A short number in the hidden list would hide parts of the log.
        ...repositories
          .flatMap((r) => [r.auth, ...r.with.map((w) => w.auth)])
          .map((a) => (a.kind === 'token' ? a.tokenEnv : a.privateKeyEnv)),
        ...AGENT_CREDENTIAL_VARS,
        ...parsed.data.claude.credentialEnv,
        ...parsed.data.copilot.credentialEnv,
        ...parsed.data.authProviders.map((p) => p.clientSecretEnv),
        ...(sessionKey === null ? [] : ['FACTORY_SESSION_KEY']),
        ...Object.values(parsed.data.secrets).flatMap((s) => ('env' in s ? [s.env] : [])),
        ...(parsed.data.runners.some((r) => r.power?.provider === 'azure-vm') ? AZURE_ENV : []),
      ]),
    ],
  };
}
