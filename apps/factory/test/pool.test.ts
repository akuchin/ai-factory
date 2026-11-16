import { describe, expect, it } from 'vitest';
import type { Store } from '../src/db/store';
import { RunnerPool } from '../src/runner/pool';
import type { Runner } from '../src/runner/types';

const runner = { name: 'r1', slots: 1 } as Runner;
const sig = new AbortController().signal;

function make(failFirst = false) {
  const calls: number[] = [];
  let first = failFirst;
  const store = {
    setRunnerBusy: async (_n: string, v: number) => {
      calls.push(v);
      if (first) {
        first = false;
        throw new Error('db down');
      }
    },
  } as unknown as Store;
  return { pool: new RunnerPool([runner], store), calls };
}

describe('RunnerPool', () => {
  it('T12: a failed setRunnerBusy gives the slot back', async () => {
    const { pool } = make(true);
    await expect(pool.acquire(sig, () => undefined)).rejects.toThrow('db down');
    const lease = await Promise.race([
      pool.acquire(sig, () => undefined),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('slot lost')), 500)),
    ]);
    expect(lease.runner).toBe(runner);
  });

  it('T13: counts go 1 then 0, and a double release stays at 0', async () => {
    const { pool, calls } = make();
    const lease = await pool.acquire(sig, () => undefined);
    await lease.release();
    await lease.release();
    expect(calls).toEqual([1, 0]);
  });
});
