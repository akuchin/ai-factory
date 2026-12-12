import { Context } from '@temporalio/activity';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HEARTBEAT_INTERVAL_MS } from '../src/temporal/heartbeat';
import { withHeartbeat } from '../src/temporal/with-heartbeat';

describe('withHeartbeat', () => {
  const heartbeat = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    heartbeat.mockClear();
    vi.spyOn(Context, 'current').mockReturnValue({ heartbeat } as unknown as Context);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('R19: sends heartbeats while the run waits, and none after it resolves', async () => {
    let done!: (value: string) => void;
    const result = withHeartbeat(() => new Promise<string>((resolve) => (done = resolve)));
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 3);
    expect(heartbeat).toHaveBeenCalledTimes(3);
    done('ok');
    expect(await result).toBe('ok');
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 3);
    expect(heartbeat).toHaveBeenCalledTimes(3);
  });

  it('R19: sends no heartbeat after the run rejects', async () => {
    let fail!: (error: Error) => void;
    const result = withHeartbeat(() => new Promise<string>((_, reject) => (fail = reject)));
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(heartbeat).toHaveBeenCalledTimes(1);
    fail(new Error('boom'));
    await expect(result).rejects.toThrow('boom');
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 3);
    expect(heartbeat).toHaveBeenCalledTimes(1);
  });
});
