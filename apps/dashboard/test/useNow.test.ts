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

  it('ticks each second by default (R1, R2)', () => {
    const now = useNow();
    hooks.mounted[0]!();
    const start = now.value;
    vi.advanceTimersByTime(999);
    expect(now.value).toBe(start);
    vi.advanceTimersByTime(1);
    expect(now.value).toBe(Date.now());
    expect(now.value).toBeGreaterThan(start);
  });

  it('ticks at the given interval (R2)', () => {
    const now = useNow(10000);
    hooks.mounted[0]!();
    const start = now.value;
    vi.advanceTimersByTime(9999);
    expect(now.value).toBe(start);
    vi.advanceTimersByTime(1);
    expect(now.value).toBe(Date.now());
    expect(now.value).toBeGreaterThan(start);
  });

  it('stops the timer on unmount (R3)', () => {
    const now = useNow(10000);
    hooks.mounted[0]!();
    hooks.unmounted[0]!();
    const start = now.value;
    vi.advanceTimersByTime(10000);
    expect(now.value).toBe(start);
    expect(vi.getTimerCount()).toBe(0);
  });
});
