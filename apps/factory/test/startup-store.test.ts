import type pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MigrationError } from '../src/db/migrations';
import { prepareStore } from '../src/startup/store';

function logSpy() {
  return vi.spyOn(console, 'log').mockImplementation(() => undefined);
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('prepareStore', () => {
  it('stops at a migration error with no retry and no connection text', async () => {
    const spy = logSpy();
    const query = vi.fn(async () => ({}));
    const migrate = vi.fn(async () => {
      throw new MigrationError('0037_x', new Error('syntax error'));
    });
    await expect(prepareStore({ query } as unknown as pg.Pool, { migrate })).rejects.toBeInstanceOf(MigrationError);
    expect(migrate).toHaveBeenCalledTimes(1);
    const all = spy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(all).toContain('Migration failed: 0037_x: syntax error');
    expect(all).not.toContain('is not available');
  });

  it('tries again only the connection', async () => {
    vi.useFakeTimers();
    logSpy();
    const query = vi.fn().mockRejectedValueOnce(new Error('refused')).mockResolvedValue({});
    const migrate = vi.fn(async () => undefined);
    const done = prepareStore({ query } as unknown as pg.Pool, { migrate });
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    expect(query).toHaveBeenCalledTimes(2);
    expect(migrate).toHaveBeenCalledTimes(1);
  });
});
