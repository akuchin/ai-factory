import type { Context } from '@temporalio/activity';
import { type EventBody, ZERO_USAGE } from '@ai-factory/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunEventLog } from '../src/events/log';
import { startControl } from '../src/temporal/run-control';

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
