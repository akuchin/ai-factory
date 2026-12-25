import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '../src/db/store';
import { type PoolPowerState, RunnerPool } from '../src/runner/pool';
import type { PowerProvider, PowerState } from '../src/runner/power-provider';
import type { Runner } from '../src/runner/types';

const runner = { name: 'r1', slots: 1 } as Runner;
const sig = new AbortController().signal;

function make(failFirst = false) {
  const calls: number[] = [];
  let first = failFirst;
  const store = {
    runners: {
      setRunnerBusy: async (_n: string, v: number) => {
        calls.push(v);
        if (first) {
          first = false;
          throw new Error('db down');
        }
      },
    },
  } as unknown as Store;
  return { pool: new RunnerPool([runner], store), calls };
}

describe('RunnerPool.lockTools', () => {
  it('takes a lease on a runner, calls lockTools on it, and releases the lease', async () => {
    const calls: string[] = [];
    const locker = {
      name: 'r2',
      slots: 1,
      lockTools: async (image: string) => {
        calls.push(`lock ${image}`);
        return [];
      },
    } as unknown as Runner;
    const store = {
      runners: { setRunnerBusy: async (_n: string, v: number) => void calls.push(`busy ${v}`) },
    } as unknown as Store;
    const pool = new RunnerPool([locker], store);
    await pool.lockTools('img', { jq: '1' }, {});
    expect(calls).toEqual(['busy 1', 'lock img', 'busy 0']);
  });
});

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

const MIN = 60000;

interface FakeVm {
  current: PowerState;
  starts: number;
  stops: number;
  failStart: boolean;
  afterStart: PowerState;
  provider: PowerProvider;
}

function fakeVm(initial: PowerState = 'stopped'): FakeVm {
  const vm: FakeVm = {
    current: initial,
    starts: 0,
    stops: 0,
    failStart: false,
    afterStart: 'running',
    provider: {
      state: async () => vm.current,
      start: async () => {
        vm.starts++;
        if (vm.failStart) throw new Error('quota');
        vm.current = 'starting';
        setTimeout(() => {
          vm.current = vm.afterStart;
        }, 3000);
      },
      stop: async () => {
        vm.stops++;
        vm.current = 'stopping';
        setTimeout(() => {
          vm.current = 'stopped';
        }, 3000);
      },
    },
  };
  return vm;
}

function makePowered(vm: FakeVm, slots = 2) {
  const r = { name: 'p1', slots, health: async () => ({ ok: true, detail: 'docker ok' }) } as unknown as Runner;
  const changes: PoolPowerState[] = [];
  const store = { runners: { setRunnerBusy: async () => undefined } } as unknown as Store;
  const pool = new RunnerPool([r], store, {
    power: new Map([
      [
        'p1',
        {
          provider: vm.provider,
          idleMinutes: 10,
          vm: 'vm1',
          pollMs: 2000,
          startTimeoutMs: 300000,
          stopTimeoutMs: 600000,
        },
      ],
    ]),
    onPowerChange: (_n, s) => changes.push(s),
  });
  return { pool, changes, r };
}

describe('RunnerPool power', () => {
  afterEach(() => vi.useRealTimers());

  it('starts a stopped VM on demand and calls onWait', async () => {
    vi.useFakeTimers();
    const vm = fakeVm();
    const { pool } = makePowered(vm);
    const onWait = vi.fn();
    const p = pool.acquire(sig, onWait);
    await vi.advanceTimersByTimeAsync(10000);
    const lease = await p;
    expect(vm.starts).toBe(1);
    expect(onWait).toHaveBeenCalled();
    expect(lease.runner.name).toBe('p1');
  });

  it('starts once for two parallel acquires', async () => {
    vi.useFakeTimers();
    const vm = fakeVm();
    const { pool } = makePowered(vm);
    const a = pool.acquire(sig, () => undefined);
    const b = pool.acquire(sig, () => undefined);
    await vi.advanceTimersByTimeAsync(10000);
    await Promise.all([a, b]);
    expect(vm.starts).toBe(1);
  });

  it('fails all waiters when start() throws, and a later acquire starts again', async () => {
    vi.useFakeTimers();
    const vm = fakeVm();
    vm.failStart = true;
    const { pool } = makePowered(vm);
    const a = pool.acquire(sig, () => undefined).then(null, (e: Error) => e);
    const b = pool.acquire(sig, () => undefined).then(null, (e: Error) => e);
    await vi.advanceTimersByTimeAsync(5000);
    for (const e of [await a, await b]) expect((e as Error).message).toContain('Cannot start the runner p1');
    expect(pool.powerState('p1')).toBe('stopped');
    vm.failStart = false;
    vm.current = 'stopped';
    const c = pool.acquire(sig, () => undefined);
    await vi.advanceTimersByTimeAsync(10000);
    await c;
    expect(vm.starts).toBe(2);
  });

  it('waits through unknown states after start and starts once', async () => {
    vi.useFakeTimers();
    const vm = fakeVm();
    vm.provider.start = async () => {
      vm.starts++;
      vm.current = 'unknown';
      setTimeout(() => {
        vm.current = 'running';
      }, 6000);
    };
    const { pool } = makePowered(vm);
    const p = pool.acquire(sig, () => undefined);
    await vi.advanceTimersByTimeAsync(10000);
    const lease = await p;
    expect(lease.runner.name).toBe('p1');
    expect(vm.starts).toBe(1);
    expect(vm.stops).toBe(0);
  });

  it('fails after 5 minutes and stops the VM', async () => {
    vi.useFakeTimers();
    const vm = fakeVm();
    vm.afterStart = 'starting';
    const { pool } = makePowered(vm);
    const a = pool.acquire(sig, () => undefined).then(null, (e: Error) => e);
    await vi.advanceTimersByTimeAsync(6 * MIN);
    const e = (await a) as Error;
    expect(e.message).toContain('5 minutes');
    expect(e.message).toContain('last state: starting');
    expect(vm.stops).toBe(1);
  });

  it('stops an idle VM once and reports the power changes', async () => {
    vi.useFakeTimers();
    const vm = fakeVm();
    const { pool, changes } = makePowered(vm);
    const p = pool.acquire(sig, () => undefined);
    await vi.advanceTimersByTimeAsync(10000);
    const lease = await p;
    await lease.release();
    await vi.advanceTimersByTimeAsync(11 * MIN);
    expect(vm.stops).toBe(1);
    expect(pool.powerState('p1')).toBe('stopped');
    expect(changes).toEqual(['starting', 'ready', 'stopping', 'stopped']);
  });

  it('does not stop the VM while a lease is held', async () => {
    vi.useFakeTimers();
    const vm = fakeVm();
    const { pool } = makePowered(vm);
    const p = pool.acquire(sig, () => undefined);
    await vi.advanceTimersByTimeAsync(10000);
    await p;
    await vi.advanceTimersByTimeAsync(30 * MIN);
    expect(vm.stops).toBe(0);
  });

  it('an acquire during stopping waits for stopped, then starts', async () => {
    vi.useFakeTimers();
    const vm = fakeVm('running');
    const { pool } = makePowered(vm);
    pool.initPower('p1', 'ready');
    await vi.advanceTimersByTimeAsync(10 * MIN + 100);
    expect(pool.powerState('p1')).toBe('stopping');
    const p = pool.acquire(sig, () => undefined);
    await vi.advanceTimersByTimeAsync(15000);
    await p;
    expect(vm.stops).toBe(1);
    expect(vm.starts).toBe(1);
  });

  it('checkPower tells an eviction and null for a running VM', async () => {
    vi.useFakeTimers();
    const vm = fakeVm();
    const { pool } = makePowered(vm);
    const p = pool.acquire(sig, () => undefined);
    await vi.advanceTimersByTimeAsync(10000);
    const lease = await p;
    expect(await lease.checkPower()).toBeNull();
    vm.current = 'unknown';
    expect(await lease.checkPower()).toBeNull();
    expect(pool.powerState('p1')).toBe('ready');
    vm.current = 'stopped';
    expect(await lease.checkPower()).toBe('The runner VM vm1 of p1 was evicted or stopped (state: stopped).');
    expect(pool.powerState('p1')).toBe('stopped');
  });

  it('an aborted waiter rejects and the other waiter gets its lease', async () => {
    vi.useFakeTimers();
    const vm = fakeVm();
    const { pool } = makePowered(vm);
    const ac = new AbortController();
    const a = pool.acquire(ac.signal, () => undefined).then(null, (e: Error) => e);
    const b = pool.acquire(sig, () => undefined);
    ac.abort();
    await vi.advanceTimersByTimeAsync(10000);
    expect(((await a) as Error).name).toBe('AbortError');
    expect((await b).runner.name).toBe('p1');
  });

  it('initPower ready with no lease stops after idleMinutes', async () => {
    vi.useFakeTimers();
    const vm = fakeVm('running');
    const { pool } = makePowered(vm);
    pool.initPower('p1', 'ready');
    await vi.advanceTimersByTimeAsync(9 * MIN);
    expect(vm.stops).toBe(0);
    await vi.advanceTimersByTimeAsync(2 * MIN);
    expect(vm.stops).toBe(1);
  });
});
