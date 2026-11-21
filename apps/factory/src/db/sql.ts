import pg from 'pg';
import { withClient } from './client';

/** Postgres returns bigint as text. The values here stay far below 2^53. */
pg.types.setTypeParser(20, (v) => Number(v));

export async function transaction<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  return withClient(pool, async (client) => {
    try {
      await client.query('begin');
      const result = await fn(client);
      await client.query('commit');
      return result;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    }
  });
}

export function firstRow<T>(rows: T[], what: string): T {
  const row = rows[0];
  if (!row) throw new Error(`${what}: the query returned no row`);
  return row;
}
