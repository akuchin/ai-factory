import type pg from 'pg';

export async function withClient<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    const result = await fn(client);
    client.release();
    return result;
  } catch (err) {
    // The connection can be broken or stay in an aborted transaction. A truthy value makes pg destroy it, not reuse it.
    client.release(err instanceof Error ? err : new Error(String(err)));
    throw err;
  }
}
