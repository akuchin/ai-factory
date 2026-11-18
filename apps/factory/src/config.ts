import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { MODEL_TIERS, type ModelTier, PROTECTED_DIRS } from '@ai-factory/shared';
import { z } from 'zod';
import { CLAUDE_TOKEN_ENV } from './agent/claude-code';
import type { GitHubAuth } from './github/auth';
import { errorMessage } from './util';
import { AGENT_CREDENTIAL_VARS } from './agent/credentials';
import { COPILOT_TOKEN_ENV } from './agent/copilot-cli';

export const AGENT_BASE_IMAGE = 'ghcr.io/akuchin/ai-factory/agent-base:1';

export const PROTECTED_TOP_DIRS = PROTECTED_DIRS.map((d) => d.split('/')[0] ?? d);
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

export const SecretName = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'use lowercase letters, digits, and dashes');
/**
 * The user "agent" must be able to write the folder.
 * Not in /work: the files must not go into the repository, the input, or the output.
 */
const SecretPath = z
  .string()
  .regex(/^\/[A-Za-z0-9._/-]+$/, 'use an absolute path with letters, digits, ".", "_", "-", and "/"')
  .refine((p) => !p.split('/').includes('..') && !p.endsWith('/'), 'use the path of a file')
  .refine((p) => p !== '/work' && !p.startsWith('/work/'), 'the folder /work belongs to the factory');

/** factory.yaml can replace each value. */
export const CLAUDE_MODELS: Record<ModelTier, string> = {
  'x-strong': 'fable',
  strong: 'opus',
  base: 'sonnet',
  light: 'haiku',
};

/**
 * factory.yaml can replace each value.
 * Copilot CLI has no model aliases and no Fable model. The values are Copilot model IDs.
 */
export const COPILOT_MODELS: Record<ModelTier, string> = {
  'x-strong': 'claude-opus-5.5',
  strong: 'claude-opus-5.5',
  base: 'claude-sonnet-5.5',
  light: 'claude-haiku-5.5',
};

export const AGENT_IDS = ['simulated', 'claude-code', 'copilot-cli'] as const;
export type AgentId = (typeof AGENT_IDS)[number];
const AgentIdSchema = z.enum(AGENT_IDS);

const ModelMap = z.partialRecord(
  z.enum(MODEL_TIERS),
  z.string().regex(/^[A-Za-z0-9._:[\]-]+$/, 'use a model alias or a model name'),
);

const AzureVmPower = z
  .object({
    provider: z.literal('azure-vm'),
    resourceGroup: z.string().min(1),
    vm: z.string().min(1),
    idleMinutes: z.number().int().min(1).default(15),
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
const Roles = z.union([RoleName.transform((r) => [r]), z.array(RoleName)]).default([]);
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

const FileSchema = z.object({
  publicUrl: z.string().url(),
  /** No provider: the mode "none", one user with all rights. */
  authProviders: z.array(AuthProvider).default([]),
  /** Roles with all rights on all repositories. */
  admins: Roles,
  gitAuthor: GitAuthor,
  pollIntervalSeconds: z.number().int().min(5).default(30),
  checkIntervalSeconds: z.number().int().min(30).default(300),
  /** The agent of all steps. A repository can set its own agent. */
  agent: AgentIdSchema.default('simulated'),
  claude: z
    .object({
      /**
       * The model of each model level: a model alias or a full model name.
       * A level that is not in the list uses the default value. See CLAUDE_MODELS.
       */
      models: ModelMap.default({}),
      /** The names of the variables with the credentials. The first variable that is set goes to the container. */
      credentialEnv: z.array(EnvName).min(1).default([CLAUDE_TOKEN_ENV]),
      /** The image when the repository has no environment. */
      image: z.string().default(AGENT_BASE_IMAGE),
    })
    // strict: the old key "model" gives a clear error, not a silent change of the model.
    .strict()
    .prefault({})
    .transform((c) => ({ ...c, models: { ...CLAUDE_MODELS, ...c.models } as Record<ModelTier, string> })),
  copilot: z
    .object({
      /**
       * The model of each model level: a Copilot model ID, for example "claude-sonnet-5.5".
       * A level that is not in the list uses the default value. See COPILOT_MODELS.
       */
      models: ModelMap.default({}),
      /**
       * The names of the variables with the token: a fine-grained personal access token with the account
       * permission "Copilot Requests" only. The first variable that is set goes to the container as
       * COPILOT_GITHUB_TOKEN.
       */
      credentialEnv: z.array(EnvName).min(1).default([COPILOT_TOKEN_ENV]),
      /** The image when the repository has no environment. */
      image: z.string().default(AGENT_BASE_IMAGE),
    })
    .strict()
    .prefault({})
    .transform((c) => ({ ...c, models: { ...COPILOT_MODELS, ...c.models } as Record<ModelTier, string> })),
  github: z
    .object({
      /**
       * false: the factory only reads GitHub, as in stage 1.
       * true: the factory pushes the task branch, opens the PR, and sets the status labels and comments.
       */
      write: z.boolean().default(false),
      /**
       * GitHub Apps by name. A repository selects one with "app". The values stay in the variables:
       * the App ID, and the private key (the PEM file, or the PEM file in base64 on one line).
       */
      apps: z.record(AppName, z.object({ appIdEnv: EnvName, privateKeyEnv: EnvName }).strict()).default({}),
    })
    .prefault({}),
  /**
   * Project secrets: a name and a source. The source is a file on the factory machine or a variable of the factory.
   * The values are not in factory.yaml, the target repository, or the database.
   */
  secrets: z
    .record(SecretName, z.union([z.object({ file: z.string().min(1) }).strict(), z.object({ env: EnvName }).strict()]))
    .default({}),
  /**
   * Named environment templates: the container image, the cache volumes, and the secrets that the template grants.
   * A step gets a secret only if it lists the secret in pipeline.yaml.
   */
  environments: z
    .record(
      z.string().regex(/^[a-z0-9-]+$/),
      z.object({
        image: z.string().min(1),
        volumes: z
          .array(z.object({ name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/), path: z.string().startsWith('/') }))
          .default([]),
        /** Secret files: the factory copies them to these paths in the container (permissions 600, user "agent"). */
        files: z.array(z.object({ secret: SecretName, path: SecretPath }).strict()).default([]),
        /** Environment variables of the container: the name of the variable and the name of the secret. */
        env: z.record(EnvName, SecretName).default({}),
        /**
         * true: each run gets its own Docker daemon (a docker:dind sidecar), for example for Testcontainers.
         * The sidecar is privileged. See "Docker in a run" in docs/DECISIONS.md.
         */
        docker: z.boolean().default(false),
      }),
    )
    .default({}),
  simulation: z
    .object({
      /** The average time of one simulated step, in seconds. */
      stepSeconds: z.number().min(1).default(12),
    })
    .prefault({}),
  repositories: z
    .array(
      z.object({
        repo: RepoName,
        /** Set one of the two: a variable with a fine-grained token, or the name of an App in github.apps. */
        tokenEnv: EnvName.optional(),
        app: AppName.optional(),
        label: z.string().min(1).default('factory'),
        /** This label starts an epic: a plan of stories on one epic branch. */
        epicLabel: z.string().min(1).default('factory-epic'),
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
        with: z.array(WithRepo).default([]),
        /** Role names. An approver is also a viewer. */
        access: z.object({ viewers: Roles, approvers: Roles }).strict().prefault({}),
      }),
    )
    .min(1),
  runners: z
    .array(
      z.object({
        name: z.string().regex(/^[a-z0-9-]+$/),
        type: z.enum(['simulated', 'docker']),
        host: z.string().default('local'),
        slots: z.number().int().min(1).default(3),
        pull: z.enum(['always', 'missing', 'never']).default('missing'),
        power: PowerSchema.optional(),
      }),
    )
    .min(1)
    .default([{ name: 'sim-1', type: 'simulated', host: 'local', slots: 3, pull: 'missing' }]),
  temporal: z
    .object({
      namespace: z.string().default('default'),
      taskQueue: z.string().default('factory'),
      uiUrl: z.string().url().default('http://localhost:8233'),
    })
    .prefault({}),
});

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

/** Reads factory.yaml and the environment. Token values stay in the environment. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const path = resolve(env.FACTORY_CONFIG ?? 'factory.yaml');
  let raw: unknown;
  try {
    raw = parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`Cannot read the configuration file ${path}: ${errorMessage(err)}`);
  }
  const parsed = FileSchema.safeParse(raw);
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
