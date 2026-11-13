import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

const RepoName = z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/, 'use the form owner/name');
const EnvName = z.string().regex(/^[A-Z_][A-Z0-9_]*$/, 'use the name of an environment variable');
const GitAuthor = z.object({ name: z.string().min(1), email: z.string().email() });
/** A folder name in /work/repo. Not ".", "..", ".git", or a folder that the agents must not change. */
const WithPath = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'use one folder name')
  .refine((p) => !['.git', '.github', '.ai-factory'].includes(p), 'this folder name is reserved');
/** A second repository of a task: "owner/name", or an object with the folder and the token. */
const WithRepo = z.union([
  RepoName.transform((repo) => ({ repo, path: undefined, tokenEnv: undefined })),
  z.object({ repo: RepoName, path: WithPath.optional(), tokenEnv: EnvName.optional() }).strict(),
]);

const FileSchema = z.object({
  publicUrl: z.string().url(),
  gitAuthor: GitAuthor,
  pollIntervalSeconds: z.number().int().min(5).default(30),
  checkIntervalSeconds: z.number().int().min(30).default(300),
  /** The agent of all steps: "simulated" or "claude-code". */
  agent: z.enum(['simulated', 'claude-code']).default('simulated'),
  claude: z
    .object({
      /** A model alias or a full model name. Empty: the default model of Claude Code. */
      model: z.string().optional(),
      /** The names of the variables with the credentials. The first variable that is set goes to the container. */
      credentialEnv: z.array(EnvName).min(1).default(['CLAUDE_CODE_OAUTH_TOKEN']),
      /** The image when the repository has no environment. */
      image: z.string().default('factory/agent-base:1'),
    })
    .default({ credentialEnv: ['CLAUDE_CODE_OAUTH_TOKEN'], image: 'factory/agent-base:1' }),
  github: z
    .object({
      /**
       * false: the factory only reads GitHub, as in stage 1.
       * true: the factory pushes the task branch, opens the PR, and sets the status labels and comments.
       */
      write: z.boolean().default(false),
    })
    .default({ write: false }),
  /** Named environment templates: the container image and the cache volumes. Secrets come later. */
  environments: z
    .record(
      z.string().regex(/^[a-z0-9-]+$/),
      z.object({
        image: z.string().min(1),
        volumes: z.array(z.object({ name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/), path: z.string().startsWith('/') })).default([]),
      }),
    )
    .default({}),
  simulation: z
    .object({
      /** The average time of one simulated step, in seconds. */
      stepSeconds: z.number().min(1).default(12),
    })
    .default({ stepSeconds: 12 }),
  repositories: z
    .array(
      z.object({
        repo: RepoName,
        tokenEnv: EnvName,
        label: z.string().min(1).default('factory'),
        /** The name of an environment template. Empty: the image of the agent. */
        environment: z.string().optional(),
        /** The Git author of the commits in this repository. Empty: gitAuthor of the factory. */
        gitAuthor: GitAuthor.optional(),
        /**
         * More repositories of the task. Each one is a checkout in /work/repo/<path>, on the same task branch.
         * The agent can change them. The factory opens a PR in each repository that has new commits.
         */
        with: z.array(WithRepo).default([]),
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
      }),
    )
    .min(1)
    .default([{ name: 'sim-1', type: 'simulated', host: 'local', slots: 3 }]),
  temporal: z
    .object({
      namespace: z.string().default('default'),
      taskQueue: z.string().default('factory'),
      uiUrl: z.string().url().default('http://localhost:8233'),
    })
    .default({ namespace: 'default', taskQueue: 'factory', uiUrl: 'http://localhost:8233' }),
});

export type FileConfig = z.infer<typeof FileSchema>;

/** A second repository of a task, with all values set. */
export interface WithRepoConfig {
  repo: string;
  /** The folder in /work/repo. Default: the name of the repository. */
  path: string;
  /** Default: tokenEnv of the main repository. */
  tokenEnv: string;
}

export type RepoConfig = Omit<FileConfig['repositories'][number], 'with'> & { with: WithRepoConfig[] };

export interface Config extends Omit<FileConfig, 'repositories'> {
  repositories: RepoConfig[];
  databaseUrl: string;
  temporalAddress: string;
  listenHost: string;
  listenPort: number;
  dataDir: string;
  dashboardDir: string;
  /** The names of all variables that contain secrets. The event log hides their values. */
  secretEnvNames: string[];
}

/** Reads factory.yaml and the environment. Token values stay in the environment. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const path = resolve(env.FACTORY_CONFIG ?? 'factory.yaml');
  let raw: unknown;
  try {
    raw = parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`Cannot read the configuration file ${path}: ${(err as Error).message}`);
  }
  const parsed = FileSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`The configuration file ${path} is not correct:\n${z.prettifyError(parsed.error)}`);
  }
  const bad = (text: string) => new Error(`The configuration file ${path} is not correct: ${text}`);
  const repositories: RepoConfig[] = parsed.data.repositories.map((r) => {
    if (r.environment && !parsed.data.environments[r.environment]) {
      throw bad(`the environment "${r.environment}" of ${r.repo} does not exist.`);
    }
    const withRepos = r.with.map((w) => ({ repo: w.repo, path: w.path ?? w.repo.split('/')[1]!, tokenEnv: w.tokenEnv ?? r.tokenEnv }));
    for (const w of withRepos) {
      if (w.repo === r.repo) throw bad(`${r.repo} is in its own "with" list.`);
      if (!WithPath.safeParse(w.path).success) throw bad(`the folder "${w.path}" of ${w.repo} is not correct. Set "path".`);
    }
    const dup = (key: 'repo' | 'path') => withRepos.find((w, i) => withRepos.findIndex((x) => x[key] === w[key]) !== i);
    if (dup('repo')) throw bad(`${dup('repo')!.repo} is two times in the "with" list of ${r.repo}.`);
    if (dup('path')) throw bad(`two repositories in the "with" list of ${r.repo} use the folder "${dup('path')!.path}".`);
    return { ...r, with: withRepos };
  });
  // The task branch is factory/<issue> in each repository of the task. Two places of one repository give
  // two tasks with the same branch, for example issue 5 of the main repository and issue 5 of the other one.
  const places = new Map<string, string>();
  for (const r of repositories) {
    for (const [name, where] of [[r.repo, 'a repository'], ...r.with.map((w) => [w.repo, `in "with" of ${r.repo}`])] as [string, string][]) {
      const first = places.get(name);
      if (first) throw bad(`${name} is ${first} and also ${where}. Use each repository in one place only.`);
      places.set(name, where);
    }
  }
  if (parsed.data.agent === 'claude-code' && parsed.data.runners.every((r) => r.type !== 'docker')) {
    throw new Error(`The configuration file ${path} is not correct: the agent "claude-code" needs a runner of the type "docker".`);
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
    secretEnvNames: [
      ...new Set([
        ...repositories.flatMap((r) => [r.tokenEnv, ...r.with.map((w) => w.tokenEnv)]),
        'CLAUDE_CODE_OAUTH_TOKEN',
        ...parsed.data.claude.credentialEnv,
      ]),
    ],
  };
}
