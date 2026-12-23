import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll } from 'vitest';
import { migrate } from '../../src/db/migrations';
import { Store } from '../../src/db/store';

const POSTGRES_IMAGE = 'postgres:17.6';
const URL_VARIABLE = 'FACTORY_TEST_DATABASE_URL';

export const NO_POSTGRES = `No PostgreSQL for the store tests. Set ${URL_VARIABLE} or start Docker.`;

function dockerAvailable(): boolean {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

export interface TestPostgres {
  available: boolean;
  store: Store;
  pool: pg.Pool;
}

export function usePostgres(): TestPostgres {
  const serverUrl = process.env[URL_VARIABLE];
  const state = {
    available: Boolean(serverUrl) || dockerAvailable(),
    store: null as Store | null,
    pool: null as pg.Pool | null,
  };
  if (!state.available && process.env.CI) throw new Error(NO_POSTGRES);
  const cleanups: (() => Promise<unknown>)[] = [];

  if (state.available) {
    beforeAll(async () => {
      let adminUrl = serverUrl;
      if (!adminUrl) {
        const { PostgreSqlContainer } = await import('@testcontainers/postgresql');
        const container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
        cleanups.push(() => container.stop());
        adminUrl = container.getConnectionUri();
      }
      const name = `factory_test_${randomBytes(6).toString('hex')}`;
      const admin = new pg.Pool({ connectionString: adminUrl, max: 1 });
      await admin.query(`create database ${name}`);
      const url = new URL(adminUrl);
      url.pathname = `/${name}`;
      const storePool = new pg.Pool({ connectionString: url.toString() });
      const readPool = new pg.Pool({ connectionString: url.toString(), max: 2 });
      for (const p of [storePool, readPool, admin]) p.on('error', () => undefined);
      cleanups.push(async () => {
        await storePool.end();
        await readPool.end();
        await admin.query(`drop database if exists ${name} with (force)`);
        await admin.end();
      });
      await migrate(storePool);
      state.store = new Store(storePool);
      state.pool = readPool;
    });
    afterAll(async () => {
      for (const c of cleanups.splice(0).reverse()) await c().catch(() => undefined);
    });
  }

  return {
    available: state.available,
    get store() {
      if (!state.store) throw new Error('The database is not ready. Use the store inside a test or a hook.');
      return state.store;
    },
    get pool() {
      if (!state.pool) throw new Error('The database is not ready. Use the pool inside a test or a hook.');
      return state.pool;
    },
  };
}
