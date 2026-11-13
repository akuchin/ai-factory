import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

const RepoName = z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/, 'use the form owner/name');
const EnvName = z.string().regex(/^[A-Z_][A-Z0-9_]*$/, 'use the name of an environment variable');

const FileSchema = z.object({
  publicUrl: z.string().url(),
  gitAuthor: z.object({ name: z.string().min(1), email: z.string().email() }),
  pollIntervalSeconds: z.number().int().min(5).default(30),
  checkIntervalSeconds: z.number().int().min(30).default(300),
  agent: z.string().default('simulated'),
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
      }),
    )
    .min(1),
  runners: z
    .array(
      z.object({
        name: z.string().regex(/^[a-z0-9-]+$/),
        type: z.enum(['simulated']),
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
      ...new Set([...parsed.data.repositories.map((r) => r.tokenEnv), 'CLAUDE_CODE_OAUTH_TOKEN']),
    ],
  };
}
