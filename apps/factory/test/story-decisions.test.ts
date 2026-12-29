import { describe, expect, it } from 'vitest';
import { storiesToRemove, storyPrAction } from '../src/domain/story';

describe('storyPrAction', () => {
  it.each([
    ['stops the merge for a closed PR', false, null, 'stop'],
    ['does not merge a merged PR again', false, new Date(0), 'skip'],
    ['merges an open PR', true, null, 'merge'],
  ] as const)('%s', (_name, open, mergedAt, action) => {
    expect(storyPrAction({ open, mergedAt })).toBe(action);
  });
});

describe('storiesToRemove', () => {
  it('removes a story that is not in the new plan, and keeps the follow-up stories', () => {
    const stored = ['a', 'b', 'fix-1', 'sync-2'].map((storyKey) => ({ storyKey }));
    expect(storiesToRemove(stored, ['a'])).toEqual([{ storyKey: 'b' }]);
  });
});
