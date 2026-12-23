import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';
import type pg from 'pg';
import { errorMessage } from '../util';
import { withClient } from './client';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));
const MIGRATIONS_TABLE = 'pgmigrations';

export type MigrationStatus = { pending: string[]; unknown: string[] };

export class MigrationError extends Error {
  constructor(
    readonly file: string,
    cause: unknown,
  ) {
    super(`Migration failed: ${file}: ${errorMessage(cause)}`);
    this.name = 'MigrationError';
  }
}

export function migrationFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => f.slice(0, -'.sql'.length))
    .sort();
}

export async function migrationStatus(pool: pg.Pool, dir = MIGRATIONS_DIR): Promise<MigrationStatus> {
  const files = migrationFiles(dir);
  const exists = await pool.query<{ t: string | null }>(`select to_regclass('public.${MIGRATIONS_TABLE}') as t`);
  let applied: string[] = [];
  if (exists.rows[0]?.t) {
    const rows = await pool.query<{ name: string }>(`select name from ${MIGRATIONS_TABLE}`);
    applied = rows.rows.map((r) => r.name);
  }
  const appliedSet = new Set(applied);
  const fileSet = new Set(files);
  return {
    pending: files.filter((f) => !appliedSet.has(f)),
    unknown: applied.filter((a) => !fileSet.has(a)).sort(),
  };
}

export async function migrate(pool: pg.Pool, dir = MIGRATIONS_DIR): Promise<void> {
  const { pending } = await migrationStatus(pool, dir);
  for (const name of pending) {
    try {
      await withClient(pool, (client) =>
        runner({
          dbClient: client,
          dir,
          migrationsTable: MIGRATIONS_TABLE,
          direction: 'up',
          // why: with checkOrder true the runner compares applied names and files by position, so a lower file name of a parallel branch stops the start.
          checkOrder: false,
          file: name,
          log: () => undefined,
        }),
      );
    } catch (err) {
      throw new MigrationError(name, err);
    }
  }
}
