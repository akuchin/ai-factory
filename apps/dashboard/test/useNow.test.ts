import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({ mounted: [] as (() => void)[], unmounted: [] as (() => void)[] }));

vi.mock('vue', async (orig) => ({
  ...(await orig<typeof import('vue')>()),
  onMounted: (fn: () => void) => hooks.mounted.push(fn),
  onBeforeUnmount: (fn: () => void) => hooks.unmounted.push(fn),
}));

import { useNow } from '../src/composables/useNow';

describe('useNow', () => {
  beforeEach(() => {
    hooks.mounted.length = 0;
    hooks.unmounted.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    [undefined, 1000],
    [10_000, 10_000],
  ])('with the interval %s, it ticks after %d ms', (interval, wait) => {
    const now = useNow(interval);
    hooks.mounted[0]!();
    const start = now.value;
    vi.advanceTimersByTime(wait - 1);
    expect(now.value).toBe(start);
    vi.advanceTimersByTime(1);
    expect(now.value).toBe(start + wait);
  });

  it('stops the timer on unmount', () => {
    const now = useNow(10000);
    hooks.mounted[0]!();
    hooks.unmounted[0]!();
    const start = now.value;
    vi.advanceTimersByTime(10000);
    expect(now.value).toBe(start);
    expect(vi.getTimerCount()).toBe(0);
  });
});
