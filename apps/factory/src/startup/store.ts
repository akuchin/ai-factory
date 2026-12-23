import type pg from 'pg';
import { migrate } from '../db/migrations';
import { errorMessage, log, retry } from '../util';

export async function prepareStore(
  pool: pg.Pool,
  deps: { migrate: (pool: pg.Pool) => Promise<void> } = { migrate },
): Promise<void> {
  await retry('PostgreSQL', () => pool.query('select 1'));
  try {
    await deps.migrate(pool);
  } catch (err) {
    log('main', errorMessage(err));
    throw err;
  }
}
