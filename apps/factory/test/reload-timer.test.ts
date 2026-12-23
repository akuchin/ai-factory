import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import { startReloadTimer } from '../src/reload-timer';

describe('startReloadTimer', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const every = (pollIntervalSeconds: number) => ({ pollIntervalSeconds }) as Config;
  const setup = () => {
    const holder = new ConfigHolder(every(30));
    const tick = vi.fn();
    const stop = startReloadTimer(holder, (c) => c.pollIntervalSeconds, tick);
    return { holder, tick, stop };
  };

  it('starts again at the new interval after a reload', async () => {
    const { holder, tick, stop } = setup();
    vi.advanceTimersByTime(30_000);
    expect(tick).toHaveBeenCalledTimes(1);
    await holder.replace(every(100));
    vi.advanceTimersByTime(99_000);
    expect(tick).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(tick).toHaveBeenCalledTimes(2);
    stop();
  });

  it('a reload with the same interval does not delay the next tick', async () => {
    const { holder, tick, stop } = setup();
    vi.advanceTimersByTime(20_000);
    await holder.replace(every(30));
    vi.advanceTimersByTime(10_000);
    expect(tick).toHaveBeenCalledTimes(1);
    stop();
  });

  it('a reload after the stop does not start the timer', async () => {
    const { holder, tick, stop } = setup();
    stop();
    await holder.replace(every(10));
    vi.advanceTimersByTime(100_000);
    expect(tick).not.toHaveBeenCalled();
  });
});
