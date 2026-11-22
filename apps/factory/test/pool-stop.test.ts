import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Store } from '../src/db/store';
import { loadConfig } from '../src/config';
import { type PoolPowerState, RunnerPool } from '../src/runner/pool';
import type { Runner } from '../src/runner/types';

const sig = new AbortController().signal;

function setup(state: () => Promise<string>) {
  const calls = { state: 0, stop: 0, start: 0 };
  let stopped = false;
  const provider = {
    state: () => {
      calls.state++;
      return stopped ? state() : Promise.resolve('running');
    },
    stop: async () => {
      calls.stop++;
      stopped = true;
    },
    start: async () => {
      calls.start++;
    },
  };
  const r = { name: 'p1', slots: 1, health: async () => ({ ok: true, detail: 'ok' }) } as unknown as Runner;
  const store = { setRunnerBusy: async () => undefined } as unknown as Store;
  const changes: PoolPowerState[] = [];
  const pool = new RunnerPool([r], store, {
    power: new Map([
      [
        'p1',
        {
          provider: provider as never,
          idleMinutes: 1,
          pollMs: 1000,
          startTimeoutMs: 20000,
          stopTimeoutMs: 10000,
        },
      ],
    ]),
    onPowerChange: (_n, s) => changes.push(s),
  });
  pool.initPower('p1', 'ready');
  return { pool, calls, changes, revive: () => (stopped = false) };
}

describe('RunnerPool stop limit', () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ['a VM that stays running', async () => 'running'],
    ['a state call that never returns', () => new Promise<string>(() => undefined)],
  ])('gives up after the limit with %s and lets the next lease start', async (_n, state) => {
    vi.useFakeTimers();
    const { pool, calls, changes, revive } = setup(state);
    await vi.advanceTimersByTimeAsync(75000);
    expect(changes).toContain('stopping');
    expect(pool.powerState('p1')).toBe('stopped');
    const after = calls.state;
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.state).toBe(after);

    revive();
    const lease = pool.acquire(sig, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.state).toBeGreaterThan(after);
    expect(calls.start).toBe(0);
    pool.initPower('p1', 'ready');
    expect((await lease).runner.name).toBe('p1');
  });
});

describe('factory.defaults.yaml power', () => {
  it('reaches the runner power config', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pool-stop-'));
    const path = join(dir, 'factory.yaml');
    writeFileSync(
      path,
      `publicUrl: http://localhost:8080
gitAuthor: { name: F, email: f@example.com }
repositories:
  - { repo: org/one, tokenEnv: ONE_TOKEN }
runners:
  - { name: r1, type: docker, power: { provider: azure-vm, resourceGroup: rg, vm: vm1 } }
`,
    );
    const config = loadConfig({ FACTORY_CONFIG: path, FACTORY_DATABASE_URL: 'postgres://x' });
    expect(config.runners[0]?.power).toMatchObject({ pollSeconds: 2, startMinutes: 5, stopMinutes: 10 });
  });
});
