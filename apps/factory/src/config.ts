import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

const RepoName = z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/, 'use the form owner/name');
const EnvName = z.string().regex(/^[A-Z_][A-Z0-9_]*$/, 'use the name of an environment variable');
const GitAuthor = z.object({ name: z.string().min(1), email: z.string().email() });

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

export interface Config extends FileConfig {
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
  for (const r of parsed.data.repositories) {
    if (r.environment && !parsed.data.environments[r.environment]) {
      throw new Error(`The configuration file ${path} is not correct: the environment "${r.environment}" of ${r.repo} does not exist.`);
    }
  }
  if (parsed.data.agent === 'claude-code' && parsed.data.runners.every((r) => r.type !== 'docker')) {
    throw new Error(`The configuration file ${path} is not correct: the agent "claude-code" needs a runner of the type "docker".`);
  }
  const databaseUrl = env.FACTORY_DATABASE_URL;
  if (!databaseUrl) throw new Error('Set the environment variable FACTORY_DATABASE_URL.');

  return {
    ...parsed.data,
    databaseUrl,
    temporalAddress: env.TEMPORAL_ADDRESS ?? 'localhost:7233',
    listenHost: env.FACTORY_LISTEN_HOST ?? '127.0.0.1',
    listenPort: Number(env.FACTORY_PORT ?? 8080),
    dataDir: resolve(env.FACTORY_DATA_DIR ?? 'data'),
    dashboardDir: resolve(env.FACTORY_DASHBOARD_DIR ?? '../dashboard/dist'),
    secretEnvNames: [
      ...new Set([
        ...parsed.data.repositories.map((r) => r.tokenEnv),
        'CLAUDE_CODE_OAUTH_TOKEN',
        ...parsed.data.claude.credentialEnv,
      ]),
    ],
  };
}
