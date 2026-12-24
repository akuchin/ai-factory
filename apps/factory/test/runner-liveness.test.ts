import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RUNNER_OFFLINE_SECONDS, watchRunners } from '../src/runner/liveness';
import type { RunnerHealth } from '../src/runner/types';

const answers = async (): Promise<RunnerHealth> => ({ ok: true, detail: 'Docker 29' });
const refuses = async (): Promise<RunnerHealth> => ({ ok: false, detail: 'connection refused' });
const hangs = (signal?: AbortSignal) =>
  new Promise<RunnerHealth>((resolve) => {
    signal?.addEventListener('abort', () => resolve({ ok: false, detail: 'aborted' }));
  });

describe('watchRunners', () => {
  let stop = () => {};
  let seen: string[] = [];
  const watch = (health: Record<string, (signal?: AbortSignal) => Promise<RunnerHealth>>, off: string[] = []) => {
    stop = watchRunners({
      runners: Object.entries(health).map(([name, check]) => ({ name, health: check })),
      isPoweredOff: (name) => off.includes(name),
      touch: async (names) => void seen.push(...names),
    });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    seen = [];
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it('marks only the runners that answer, also when another runner hangs', async () => {
    watch({ good: answers, refused: refuses, hung: hangs });
    await vi.advanceTimersByTimeAsync(RUNNER_OFFLINE_SECONDS * 1000);
    expect(new Set(seen)).toEqual(new Set(['good']));
  });

  it('marks a runner again after a check that hung', async () => {
    let check: (signal?: AbortSignal) => Promise<RunnerHealth> = hangs;
    watch({ r: (signal) => check(signal) });
    await vi.advanceTimersByTimeAsync(RUNNER_OFFLINE_SECONDS * 1000);
    expect(seen).toEqual([]);
    check = answers;
    await vi.advanceTimersByTimeAsync(RUNNER_OFFLINE_SECONDS * 1000);
    expect(seen).toContain('r');
  });

  it('does not connect to a runner whose VM the factory stopped, and does not show it as broken', async () => {
    const health = vi.fn(refuses);
    watch({ vm: health }, ['vm']);
    await vi.advanceTimersByTimeAsync(RUNNER_OFFLINE_SECONDS * 1000);
    expect(health).not.toHaveBeenCalled();
    expect(seen).toContain('vm');
  });
});
