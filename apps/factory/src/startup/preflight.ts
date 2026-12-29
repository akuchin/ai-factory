import { existsSync } from 'node:fs';
import { Connection } from '@temporalio/client';
import { type Config, loadConfig } from '../config';
import { type MigrationStatus, migrationStatus } from '../db/migrations';
import { Store } from '../db/store';
import { GitHubTokens } from '../github/auth';
import { Redactor } from '../events/log';
import { readObjectStore } from '../storage/check';
import type { makeObjectStore } from '../storage/make-store';
import { errorMessage } from '../util';
import { dockerEndpointProblems } from './docker-endpoint';

export type PreflightResult = { ok: boolean; lines: string[] };

export type PreflightDeps = {
  postgres: (config: Config) => Promise<void>;
  temporal: (config: Config) => Promise<void>;
  migrations: (config: Config) => Promise<MigrationStatus>;
  objects?: typeof makeObjectStore;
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

async function migrations(config: Config): Promise<MigrationStatus> {
  const store = Store.connect(config.databaseUrl);
  try {
    return await migrationStatus(store.pool);
  } finally {
    await store.close();
  }
}

export const liveDeps: PreflightDeps = { postgres, temporal, migrations };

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
  let postgresOk = false;
  for (const [name, check] of checks) {
    try {
      await check(config);
      lines.push(`${name}: OK.`);
      if (name === 'PostgreSQL') postgresOk = true;
    } catch (err) {
      ok = false;
      lines.push(`${name}: ${errorMessage(err)}`);
    }
  }
  if (postgresOk) {
    try {
      const status = await deps.migrations(config);
      if (status.unknown.length > 0) {
        ok = false;
        lines.push(`Migrations: the database has migrations that are not in this image: ${status.unknown.join(', ')}.`);
      } else if (status.pending.length > 0) {
        lines.push(`Migrations: OK (the start applies ${status.pending.join(', ')}).`);
      } else {
        lines.push('Migrations: OK (nothing to apply).');
      }
    } catch (err) {
      ok = false;
      lines.push(`Migrations: ${errorMessage(err)}`);
    }
  }
  if (config.storage.type !== 'file') {
    try {
      await readObjectStore(config, env, new Redactor(config.secretEnvNames, env), deps.objects);
      lines.push('Object store: OK.');
    } catch (err) {
      ok = false;
      lines.push(errorMessage(err));
    }
  }
  return { ok, lines };
}
