import { describe, expect, it } from 'vitest';
import { MAX_SETUP_MINUTES } from '@ai-factory/shared';
import { syncTimeout } from '../src/temporal/workflow/runtime';

const limit = (maxSeconds: number) => ({ script: 'true', source: 'x', maxSeconds });

describe('syncTimeout', () => {
  it('adds the limits of the prepare and the check scripts, in milliseconds', () => {
    const git = syncTimeout(null, null);
    expect(git).toBeGreaterThan(0);
    expect(syncTimeout(null, limit(200))).toBe(git + 200_000);
    expect(syncTimeout(limit(100), limit(200))).toBe(git + 300_000);
  });
});

describe('syncTimeout with a setup limit', () => {
  it('keeps space for the largest setup limit of a runner', () => {
    expect(syncTimeout(null, null)).toBeGreaterThan(MAX_SETUP_MINUTES * 60_000);
  });
});
