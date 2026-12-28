import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '../src/db/store';
import { DiskGuard, type DiskState } from '../src/runner/disk-guard';
import { RunnerPool } from '../src/runner/pool';
import type { PowerState } from '../src/runner/power-provider';
import type { DiskPlan, Runner, RunnerDisk } from '../src/runner/types';
import { AbortError } from '../src/util';

const LIMITS = { cleanBelowPercent: 15, stopBelowPercent: 5, tidyHours: 24 };
const HOUR = 60 * 60_000;
const store = { runners: { setRunnerBusy: async () => undefined } } as unknown as Store;

function fakeDisk(free: number, gains: number[] = []) {
  const state = { free, leftRuns: 1, removedCaches: 0, tidies: 0, gate: Promise.resolve() };
  const disk: RunnerDisk = {
    freePercent: async () => {
      await state.gate;
      return state.free;
    },
    removeLeftRuns: async () => {
      state.leftRuns = 0;
    },
    tidy: async () => {
      state.tidies++;
    },
    async *reclaim() {
      for (const gain of gains) {
        state.removedCaches++;
        state.free += gain;
        yield;
      }
    },
  };
  return Object.assign(state, { disk });
}

function setup(disks: Record<string, ReturnType<typeof fakeDisk>>, slots = 2) {
  const runners = Object.entries(disks).map(([name, d]) => ({ name, host: name, slots, disk: d.disk }) as Runner);
  const changes: [string, DiskState][] = [];
  const guard = new DiskGuard({
    plan: () => ({}) as DiskPlan,
    limits: () => LIMITS,
    onChange: (host, state) => changes.push([host, state]),
  });
  const pool = new RunnerPool(runners, store, { disk: guard });
  const waits: string[][] = [];
  const acquire = (signal = new AbortController().signal, only?: string) =>
    pool.acquire(
      signal,
      (low) => waits.push(low),
      (r) => !only || r.name === only,
      undefined,
      only !== undefined,
    );
  return { pool, acquire, waits, changes };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('the disk check before a run', () => {
  it('removes no cache when there is sufficient space', async () => {
    const a = fakeDisk(15, [50]);
    await setup({ a }).acquire();
    expect(a.removedCaches).toBe(0);
  });

  it('removes caches only until there is sufficient space, and never the containers of runs', async () => {
    const a = fakeDisk(4, [6, 10, 50]);
    const lease = await setup({ a }).acquire();
    expect(lease.runner.name).toBe('a');
    expect(a).toMatchObject({ removedCaches: 2, leftRuns: 1 });
  });

  it('does not remove the caches again on the same day when the host is above the stop limit', async () => {
    const a = fakeDisk(8, [1]);
    const { acquire } = setup({ a });
    await (await acquire()).release();
    await vi.advanceTimersByTimeAsync(HOUR);
    await (await acquire()).release();
    expect(a.removedCaches).toBe(1);
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    await (await acquire()).release();
    expect(a.removedCaches).toBe(2);
  });

  it('uses another runner when the disk of the first one stays full', async () => {
    const { acquire, changes } = setup({ a: fakeDisk(2), b: fakeDisk(50) });
    expect((await acquire()).runner.name).toBe('b');
    expect(changes).toContainEqual(['a', { freePercent: 2, low: true }]);
  });

  it('waits with the name of the full runner, and continues when there is space again', async () => {
    const a = fakeDisk(2);
    const { pool, acquire, waits } = setup({ a });
    let leased = false;
    const lease = acquire().then(() => {
      leased = true;
    });
    await vi.advanceTimersByTimeAsync(5000);
    await pool.keepDisks();
    await vi.advanceTimersByTimeAsync(5000);
    expect(leased).toBe(false);
    expect(waits.at(-1)).toEqual(['a']);
    a.free = 40;
    await pool.keepDisks();
    await vi.advanceTimersByTimeAsync(1000);
    await lease;
    expect(leased).toBe(true);
  });

  it('lets a run connect again to its container on a full host', async () => {
    const { acquire } = setup({ a: fakeDisk(2) });
    expect((await acquire(undefined, 'a')).runner.name).toBe('a');
  });

  it('starts the run when the space cannot be read', async () => {
    const a = fakeDisk(50);
    a.disk.freePercent = async () => {
      throw new Error('no df');
    };
    expect((await setup({ a }).acquire()).runner.name).toBe('a');
  });

  it('gives the slot back when the run is cancelled during the check', async () => {
    const a = fakeDisk(50);
    let open = () => {};
    a.gate = new Promise((resolve) => {
      open = resolve;
    });
    const { acquire } = setup({ a }, 1);
    const cancel = new AbortController();
    const first = expect(acquire(cancel.signal)).rejects.toThrow(AbortError);
    await vi.advanceTimersByTimeAsync(1500);
    cancel.abort();
    await first;
    open();
    expect((await acquire()).runner.name).toBe('a');
  });
});

describe('a runner on demand with a full disk', () => {
  function onDemand(disk: ReturnType<typeof fakeDisk>, slots = 1) {
    let vm: PowerState = 'stopped';
    const runner = {
      name: 'vm',
      host: 'vm',
      slots,
      disk: disk.disk,
      health: async () => ({ ok: true, detail: '' }),
    } as unknown as Runner;
    const provider = {
      state: async () => vm,
      start: async () => {
        vm = 'running';
      },
      stop: async () => {
        vm = 'stopped';
      },
    };
    const power = { provider, idleMinutes: 15, pollMs: 100, startTimeoutMs: HOUR, stopTimeoutMs: HOUR };
    const guard = new DiskGuard({ plan: () => ({}) as DiskPlan, limits: () => LIMITS });
    const pool = new RunnerPool([runner], store, { disk: guard, power: new Map([['vm', power]]) });
    const acquire = () => pool.acquire(new AbortController().signal, () => undefined);
    return { pool, acquire, vm: () => vm };
  }

  it('stops the VM and fails the waiting run, and a later run starts the VM again', async () => {
    const a = fakeDisk(2);
    const { pool, acquire, vm } = onDemand(a);
    const failed = acquire().then(
      () => null,
      (err: Error) => err.message,
    );
    await vi.advanceTimersByTimeAsync(5000);
    expect(vm()).toBe('running');
    await pool.keepDisks();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await failed).toMatch(/disk of the runner vm is full/);
    expect(vm()).toBe('stopped');
    expect(a.leftRuns).toBe(0);
    a.free = 50;
    const lease = acquire();
    await vi.advanceTimersByTimeAsync(5000);
    expect((await lease).runner.name).toBe('vm');
  });

  it('does not stop the VM while another run uses it', async () => {
    const a = fakeDisk(50);
    const { pool, acquire, vm } = onDemand(a, 2);
    const first = acquire();
    await vi.advanceTimersByTimeAsync(5000);
    const lease = await first;
    await vi.advanceTimersByTimeAsync(HOUR);
    a.free = 2;
    const second = acquire().then(
      () => null,
      (err: Error) => err.message,
    );
    await vi.advanceTimersByTimeAsync(5000);
    await pool.keepDisks();
    await vi.advanceTimersByTimeAsync(5000);
    expect(vm()).toBe('running');
    await lease.release();
    await pool.keepDisks();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await second).toMatch(/is full/);
    expect(vm()).toBe('stopped');
  });
});

describe('the regular cleaning', () => {
  it('removes left containers only when the host has no run and no detached run', async () => {
    const a = fakeDisk(50);
    const { pool, acquire } = setup({ a });
    const lease = await acquire();
    await pool.keepDisks();
    expect(a.leftRuns).toBe(1);
    pool.hold('run-1', 'a');
    await lease.release();
    await pool.keepDisks();
    expect(a.leftRuns).toBe(1);
    pool.unhold('run-1');
    await pool.keepDisks();
    expect(a.leftRuns).toBe(0);
  });

  it('sees the runs of another runner on the same host', async () => {
    const a = fakeDisk(50);
    const runner = (name: string) => ({ name, host: 'h', slots: 1, disk: a.disk }) as Runner;
    const guard = new DiskGuard({ plan: () => ({}) as DiskPlan, limits: () => LIMITS });
    const pool = new RunnerPool([runner('one'), runner('two')], store, { disk: guard });
    await pool.acquire(new AbortController().signal, () => undefined);
    await pool.keepDisks();
    expect(a.leftRuns).toBe(1);
  });

  it('gives no slot during the cleaning, not even for a reconnect, and cleans one time in tidyHours', async () => {
    const a = fakeDisk(50);
    let open = () => {};
    a.gate = new Promise((resolve) => {
      open = resolve;
    });
    const { pool, acquire } = setup({ a });
    const cleaning = pool.keepDisks();
    let leased = false;
    const lease = acquire(undefined, 'a').then((l) => {
      leased = true;
      return l;
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect(leased).toBe(false);
    open();
    await cleaning;
    await vi.advanceTimersByTimeAsync(1000);
    await (await lease).release();
    await pool.keepDisks();
    expect(a.tidies).toBe(1);
    await vi.advanceTimersByTimeAsync(LIMITS.tidyHours * HOUR);
    await pool.keepDisks();
    expect(a.tidies).toBe(2);
  });
});
