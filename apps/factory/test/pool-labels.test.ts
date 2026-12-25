import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '../src/db/store';
import { runnerMatches } from '../src/runner/labels';
import { RunnerPool } from '../src/runner/pool';
import type { Runner } from '../src/runner/types';

const store = { runners: { setRunnerBusy: async () => undefined } } as unknown as Store;
const runner = { name: 'server', slots: 1, type: 'docker' } as Runner;
const sig = new AbortController().signal;

function make(labels: string[]) {
  const pool = new RunnerPool([runner], store, { labels: new Map([['server', labels]]) });
  const accepts = (repoLabels: () => string[]) => (r: Runner) =>
    runnerMatches({ name: r.name, labels: pool.labelsOf(r.name) }, repoLabels());
  return { pool, accepts };
}

describe('RunnerPool labels', () => {
  afterEach(() => vi.useRealTimers());

  it('R7: waits with no matching runner, tells it, and stops on abort', async () => {
    vi.useFakeTimers();
    const { pool, accepts } = make(['linux']);
    const ac = new AbortController();
    const onNoMatch = vi.fn();
    const onWait = vi.fn();
    const p = pool.acquire(
      ac.signal,
      onWait,
      accepts(() => ['java']),
      onNoMatch,
    );
    const done = p.then(
      () => 'lease',
      (e: Error) => e,
    );
    await vi.advanceTimersByTimeAsync(3000);
    expect(onNoMatch).toHaveBeenCalledExactlyOnceWith(true);
    expect(onWait).toHaveBeenCalled();
    ac.abort();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await done).toBeInstanceOf(Error);
  });

  it('R9: gets the runner after a reload adds the label', async () => {
    vi.useFakeTimers();
    const { pool, accepts } = make(['linux']);
    const onNoMatch = vi.fn();
    const p = pool.acquire(
      sig,
      () => undefined,
      accepts(() => ['java']),
      onNoMatch,
    );
    await vi.advanceTimersByTimeAsync(2000);
    pool.setLabels(new Map([['server', ['linux', 'java']]]));
    await vi.advanceTimersByTimeAsync(2000);
    const lease = await p;
    expect(lease.runner).toBe(runner);
    expect(onNoMatch.mock.calls).toEqual([[true], [false]]);
  });

  it('R9: gets the runner after the repository gets labels', async () => {
    vi.useFakeTimers();
    const { pool, accepts } = make(['linux']);
    let repoLabels: string[] = [];
    const p = pool.acquire(
      sig,
      () => undefined,
      accepts(() => repoLabels),
    );
    await vi.advanceTimersByTimeAsync(2000);
    repoLabels = ['server'];
    await vi.advanceTimersByTimeAsync(2000);
    expect((await p).runner).toBe(runner);
  });

  it('R12: a lease stays after the label is removed', async () => {
    const { pool, accepts } = make(['java']);
    const lease = await pool.acquire(
      sig,
      () => undefined,
      accepts(() => ['java']),
    );
    pool.setLabels(new Map([['server', []]]));
    expect(lease.runner).toBe(runner);
    await expect(lease.release()).resolves.toBeUndefined();
  });

  it('does not start a VM for a run that the runner does not match', async () => {
    vi.useFakeTimers();
    const start = vi.fn();
    const provider = { state: async () => 'stopped', start, stop: async () => undefined };
    const r = { name: 'p1', slots: 1, health: async () => ({ ok: true, detail: '' }) } as unknown as Runner;
    const pool = new RunnerPool([r], store, {
      labels: new Map([['p1', ['linux']]]),
      power: new Map([
        [
          'p1',
          { provider: provider as never, idleMinutes: 10, pollMs: 2000, startTimeoutMs: 300000, stopTimeoutMs: 600000 },
        ],
      ]),
    });
    const ac = new AbortController();
    const p = pool
      .acquire(
        ac.signal,
        () => undefined,
        (x) => runnerMatches({ name: x.name, labels: pool.labelsOf(x.name) }, ['java']),
      )
      .catch(() => undefined);
    await vi.advanceTimersByTimeAsync(5000);
    expect(start).not.toHaveBeenCalled();
    ac.abort();
    await vi.advanceTimersByTimeAsync(1000);
    await p;
  });
});
