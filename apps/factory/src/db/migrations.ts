import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';
import type pg from 'pg';
import { withClient } from './client';

/** Add a new file with the next number. Do not change old files. */
const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));
const MIGRATIONS_TABLE = 'pgmigrations';

export async function migrate(pool: pg.Pool): Promise<void> {
  await withClient(pool, (client) =>
    // node-pg-migrate takes an advisory lock and runs each file in a transaction.
    runner({
      dbClient: client,
      dir: MIGRATIONS_DIR,
      migrationsTable: MIGRATIONS_TABLE,
      direction: 'up',
      checkOrder: true,
      log: () => undefined,
    }),
  );
}
