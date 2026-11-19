import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { withClient } from '../src/db/client';

function fakePool() {
  const release = vi.fn();
  const client = { release } as unknown as pg.PoolClient;
  const pool = { connect: vi.fn(async () => client) } as unknown as pg.Pool;
  return { pool, client, release };
}

describe('withClient', () => {
  it('returns the result and releases without an argument', async () => {
    const { pool, client, release } = fakePool();
    await expect(withClient(pool, async (c) => (c === client ? 42 : 0))).resolves.toBe(42);
    expect(release).toHaveBeenCalledTimes(1);
    expect(release.mock.calls[0]?.[0]).toBeUndefined();
  });

  it('destroys the client and throws the same Error', async () => {
    const { pool, release } = fakePool();
    const error = new Error('x');
    await expect(
      withClient(pool, async () => {
        throw error;
      }),
    ).rejects.toBe(error);
    expect(release).toHaveBeenCalledTimes(1);
    expect(release.mock.calls[0]?.[0]).toBe(error);
  });

  it('wraps a value that is not an Error for release', async () => {
    const { pool, release } = fakePool();
    await expect(
      withClient(pool, async () => {
        throw 'boom';
      }),
    ).rejects.toBe('boom');
    expect(release).toHaveBeenCalledTimes(1);
    const arg = release.mock.calls[0]?.[0];
    expect(arg).toBeInstanceOf(Error);
    expect((arg as Error).message).toBe('boom');
  });

  it('throws the connect error and does not call fn', async () => {
    const error = new Error('down');
    const pool = { connect: async () => Promise.reject(error) } as unknown as pg.Pool;
    const fn = vi.fn();
    await expect(withClient(pool, fn)).rejects.toBe(error);
    expect(fn).not.toHaveBeenCalled();
  });
});
