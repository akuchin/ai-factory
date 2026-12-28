import type { Context } from '@temporalio/activity';
import { type EventBody, ZERO_USAGE } from '@ai-factory/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunEventLog } from '../src/events/log';
import { BuildTimeLimitError } from '../src/runner/docker-image-build';
import { decideAbort, startControl } from '../src/temporal/run-control';
import { findReconnect } from '../src/temporal/run-slot';

const usage = (costUsd: number): EventBody => ({ type: 'usage', usage: { ...ZERO_USAGE, costUsd } });

describe('startControl', () => {
  it('stops the run when the reported cost goes above the limit, and not at the limit', () => {
    const ctx = { cancellationSignal: new AbortController().signal, heartbeat: () => {} } as unknown as Context;
    const events = { emit: () => {} } as unknown as RunEventLog;
    const control = startControl(ctx, { maxSeconds: 60, maxCostUsd: 0.05 } as never, events, 'run');
    try {
      control.emit('agent', usage(0.05));
      expect(control.signal.aborted).toBe(false);
      control.emit('agent', usage(0.06));
      expect(control.signal.aborted).toBe(true);
      expect(control.reason()).toBe('cost_limit');
    } finally {
      control.dispose();
    }
  });
});

describe('setup limit', () => {
  afterEach(() => vi.useRealTimers());

  const open = (maxSeconds: number, timeLimitAtSlot = false) => {
    vi.useFakeTimers();
    const ctx = { cancellationSignal: new AbortController().signal, heartbeat: () => {} } as unknown as Context;
    const events = { emit: () => {} } as unknown as RunEventLog;
    return startControl(ctx, { maxSeconds, maxCostUsd: 1 } as never, events, 'run', undefined, timeLimitAtSlot);
  };

  it('stops a setup that does not end, and names the runner, the phase and the limit', () => {
    const control = open(3600);
    control.startSetup('r1', 600);
    control.setupPhase('tools_install');
    vi.advanceTimersByTime(600_000);
    expect(control.reason()).toBe('setup_limit');
    expect(control.setupError()).toBe(
      'The setup of the workspace on runner r1 did not end in 10 minutes. Phase: the installation of the tools.',
    );
    control.dispose();
  });

  it('does not stop a long run after the workspace is ready', () => {
    const control = open(3600);
    control.startSetup('r1', 600);
    control.setupPhase('ready');
    vi.advanceTimersByTime(1_200_000);
    expect(control.signal.aborted).toBe(false);
    control.dispose();
  });

  it('starts the time limit of a check-only step only at the slot', () => {
    const control = open(60, true);
    vi.advanceTimersByTime(120_000);
    expect(control.signal.aborted).toBe(false);
    control.startTimeLimit();
    vi.advanceTimersByTime(60_000);
    expect(control.reason()).toBe('time_limit');
    control.dispose();
  });
});

describe('image build', () => {
  afterEach(() => vi.useRealTimers());

  const ctx = (heartbeat: (d: unknown) => void = () => {}) =>
    ({ cancellationSignal: new AbortController().signal, heartbeat }) as unknown as Context;
  const events = { emit: () => {} } as unknown as RunEventLog;
  const step = { maxSeconds: 1000, maxCostUsd: 1 } as never;

  it.each([
    ['setup_limit', 600, 3600],
    ['time_limit', 3600, 600],
  ])('stands still for the %s during a build, and then has the time that was left', (reason, setup, maxSeconds) => {
    vi.useFakeTimers();
    const control = startControl(ctx(), { maxSeconds, maxCostUsd: 1 } as never, events, 'run');
    control.startSetup('r1', setup);
    vi.advanceTimersByTime(100_000);
    control.setupPhase('image_build');
    vi.advanceTimersByTime(7_200_000);
    expect(control.signal.aborted).toBe(false);
    control.setupPhase('container');
    vi.advanceTimersByTime(499_000);
    expect(control.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(control.reason()).toBe(reason);
    control.dispose();
  });

  it('does not count the time of the build after a reconnect', async () => {
    vi.useFakeTimers();
    let details: unknown;
    const first = startControl(
      ctx((d) => (details = d)),
      step,
      events,
      'run-1',
    );
    const startedAt = Date.now();
    first.setupPhase('image_build');
    vi.advanceTimersByTime(5_000_000);
    first.setupPhase('ready');
    vi.advanceTimersByTime(60_000);
    first.dispose();

    const run = { id: 'run-1', taskId: 1, step: 'code', runner: 'r1', state: 'detached' };
    const runner = { name: 'r1', inspect: async () => ({ workspace: { id: 'c' }, started: true }) };
    const deps = {
      store: {
        runs: { previousOutcomes: async () => ['detached'], getRun: async () => run, claimDetached: async () => true },
      },
      pool: { runners: [runner], powerState: () => 'ready' },
    };
    const reconnect = await findReconnect(
      deps as never,
      { info: { heartbeatDetails: details } } as unknown as Context,
      1,
      { name: 'code' } as never,
    );
    const second = startControl(ctx(), step, events, 'run-1', {
      startedAt,
      loggedLine: 0,
      pausedMs: reconnect?.pausedMs,
    });
    vi.advanceTimersByTime(900_000);
    expect(second.signal.aborted).toBe(false);
    vi.advanceTimersByTime(60_000);
    expect(second.reason()).toBe('time_limit');
    second.dispose();
  });

  it('gives a build above its limit the decision of a setup limit', () => {
    const thrown = new BuildTimeLimitError('too long');
    expect(decideAbort(null, thrown, null, step)).toEqual({ kind: 'setup', error: 'too long' });
  });
});
