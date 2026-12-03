import { existsSync } from 'node:fs';
import { Connection } from '@temporalio/client';
import { type Config, loadConfig } from '../config';
import { Store } from '../db/store';
import { GitHubTokens } from '../github/auth';
import { errorMessage } from '../util';
import { dockerEndpointProblems } from './docker-endpoint';

export type PreflightResult = { ok: boolean; lines: string[] };

export type PreflightDeps = {
  postgres: (config: Config) => Promise<void>;
  temporal: (config: Config) => Promise<void>;
};

async function postgres(config: Config): Promise<void> {
  const store = Store.connect(config.databaseUrl);
  try {
    await store.pool.query('select 1');
  } finally {
    await store.close();
  }
}

async function temporal(config: Config): Promise<void> {
  const connection = await Connection.connect({ address: config.temporalAddress, connectTimeout: '10s' });
  try {
    await connection.workflowService.describeNamespace({ namespace: config.temporal.namespace });
  } finally {
    await connection.close();
  }
}

export const liveDeps: PreflightDeps = { postgres, temporal };

export async function preflight(env: NodeJS.ProcessEnv, deps: PreflightDeps = liveDeps): Promise<PreflightResult> {
  let config: Config;
  try {
    config = loadConfig(env);
  } catch (err) {
    return { ok: false, lines: [`Configuration: ${errorMessage(err)}`] };
  }
  const lines = [`Configuration: OK (${config.repositories.length} repositories).`];
  const tokens = new GitHubTokens(env);
  for (const r of config.repositories) {
    const missing = tokens.missingEnv(r.auth);
    if (missing) lines.push(`Warning: ${missing} is not set. ${r.repo} cannot be polled.`);
  }
  let ok = true;
  for (const problem of dockerEndpointProblems(config, env, existsSync)) {
    ok = false;
    lines.push(`Docker: ${problem}`);
  }
  const checks = [
    ['PostgreSQL', deps.postgres],
    ['Temporal', deps.temporal],
  ] as const;
  for (const [name, check] of checks) {
    try {
      await check(config);
      lines.push(`${name}: OK.`);
    } catch (err) {
      ok = false;
      lines.push(`${name}: ${errorMessage(err)}`);
    }
  }
  return { ok, lines };
}
