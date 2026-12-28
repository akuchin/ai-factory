import { describe, expect, it } from 'vitest';
import { MAX_IMAGE_BUILD_MINUTES, MAX_SETUP_MINUTES } from '@ai-factory/shared';
import { agentTimeoutSeconds, syncTimeout } from '../src/temporal/workflow/runtime';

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
  it('keeps space for the largest setup limit of a runner and the largest build limit', () => {
    expect(syncTimeout(null, null)).toBeGreaterThan((MAX_SETUP_MINUTES + MAX_IMAGE_BUILD_MINUTES) * 60_000);
  });

  it('keeps space for the largest build limit in an agent step', () => {
    const step = { role: 'code', maxSeconds: 1000 } as never;
    expect(agentTimeoutSeconds(step, limit(200))).toBeGreaterThan(1200 + MAX_IMAGE_BUILD_MINUTES * 60);
  });
});
