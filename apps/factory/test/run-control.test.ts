import type { Context } from '@temporalio/activity';
import { type EventBody, ZERO_USAGE } from '@ai-factory/shared';
import { describe, expect, it } from 'vitest';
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
