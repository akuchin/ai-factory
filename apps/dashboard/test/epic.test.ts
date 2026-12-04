import { describe, expect, it } from 'vitest';
import type { EpicDto, EpicStoryDto } from '@ai-factory/shared';
import {
  depDone,
  endedWithoutMerge,
  epicChip,
  epicMark,
  storyLabel,
  epicCost,
  epicProgress,
  syncBlocked,
  waitText,
} from '../src/epic';

const story = (key: string, o: Partial<EpicStoryDto> = {}): EpicStoryDto => ({
  key,
  title: key,
  body: '',
  acceptance: [],
  dependsOn: [],
  areas: [],
  taskId: null,
  state: null,
  skipped: false,
  prNumber: null,
  prUrl: null,
  mergedSha: null,
  costUsd: 0,
  ...o,
});

describe('endedWithoutMerge', () => {
  it('is true for a cancelled story and a story with a closed PR', () => {
    expect(endedWithoutMerge(story('a', { state: 'cancelled' }))).toBe(true);
    expect(endedWithoutMerge(story('a', { state: 'pr_closed' }))).toBe(true);
  });
  it('is false for a skipped, a waiting, a failed, and a merged story', () => {
    expect(endedWithoutMerge(story('a', { state: 'cancelled', skipped: true }))).toBe(false);
    expect(endedWithoutMerge(story('a'))).toBe(false);
    expect(endedWithoutMerge(story('a', { state: 'failed' }))).toBe(false);
    expect(endedWithoutMerge(story('a', { state: 'merged' }))).toBe(false);
  });
});

describe('epicCost', () => {
  it('splits the total into the epic runs and all stories, also the failed, cancelled, and older-plan ones', () => {
    expect(epicCost({ costUsd: 1, totalCostUsd: 31 })).toEqual({ epicRunsUsd: 1, storiesUsd: 30, totalUsd: 31 });
  });
});

describe('epicProgress', () => {
  it('counts the merged and the skipped plan stories', () => {
    const epic: EpicDto = {
      plan: null,
      planVersion: 1,
      branch: 'factory/epic-7',
      stories: [
        story('a', { state: 'merged', costUsd: 1 }),
        story('b', { state: 'cancelled', skipped: true, costUsd: 0.5 }),
        story('c', { state: 'coding' }),
      ],
      fixStories: [story('fix-1', { state: 'merged', costUsd: 0.25 })],
    };
    expect(epicProgress(epic)).toEqual({ done: 2, skipped: 1, total: 3 });
  });

  it('counts a skipped story as done, so 5 merged and 1 skipped give 6/6', () => {
    const stories = [
      ...['a', 'b', 'c', 'd', 'e'].map((k) => story(k, { state: 'merged' })),
      story('f', { state: 'cancelled', skipped: true }),
    ];
    const epic: EpicDto = { plan: null, planVersion: 1, branch: null, stories, fixStories: [] };
    expect(epicProgress(epic)).toMatchObject({ done: 6, skipped: 1, total: 6 });
  });

  it('counts a skipped story with the state merged one time', () => {
    const epic: EpicDto = {
      plan: null,
      planVersion: 1,
      branch: null,
      stories: [story('a', { state: 'merged', skipped: true })],
      fixStories: [],
    };
    expect(epicProgress(epic)).toMatchObject({ done: 1, skipped: 1, total: 1 });
  });
});

describe('syncBlocked', () => {
  it('is true when the blocked step is the sync', () => expect(syncBlocked({ step: 'sync', error: null })).toBe(true));
  it('finds the sync reason on any line of the error', () => {
    expect(
      syncBlocked({ step: 'api', error: 'The story "api" ended.\nThe sync of the epic branch has a conflict' }),
    ).toBe(true);
  });
  it('is false for a story reason', () => {
    expect(syncBlocked({ step: 'api', error: 'The story "api" was cancelled.' })).toBe(false);
  });
});

describe('epicMark', () => {
  it('marks an epic and a story, and not a usual task', () => {
    const gh = { repo: 'o/r', tracker: 'github' as const, issueKey: '7' };
    expect(epicMark({ ...gh, kind: 'epic', storyKey: '' })).toBe('epic');
    expect(epicMark({ ...gh, kind: 'story', storyKey: 'db-schema' })).toBe('epic #7 · db-schema');
    expect(epicMark({ ...gh, kind: 'task', storyKey: '' })).toBeNull();
  });

  it('shows the key of a Jira epic in a story mark', () => {
    const jira = { repo: 'o/r', tracker: 'jira' as const, issueKey: 'PROJ-123' };
    expect(epicMark({ ...jira, kind: 'story', storyKey: 's1' })).toBe('epic PROJ-123 · s1');
  });
});

describe('storyLabel and epicChip', () => {
  it('shows the story key', () => {
    expect(storyLabel({ storyKey: 'recent-projects' })).toBe('recent-projects');
  });

  it('shows the progress, and the need-you part only when N > 0', () => {
    expect(epicChip({ done: 3, total: 3, needYou: 0 })).toEqual({ text: 'epic · 3/3 done', needYou: null });
    expect(epicChip({ done: 1, total: 4, needYou: 2 })).toEqual({ text: 'epic · 1/4 done', needYou: '2 need you' });
  });
});

describe('waitText', () => {
  it('tells why a story that did not start waits', () => {
    const tab = story('tab', { state: 'coding', areas: ['crates/ui/src/contrib.rs', 'crates/ui/src/tabs'] });
    const status = story('status', {
      dependsOn: ['item'],
      areas: ['crates/ui/src/contrib.rs', 'crates/ui/src/status'],
    });
    const quick = story('quick', { dependsOn: ['tab'] });
    const free = story('free', { areas: ['crates/ui/src/notify'] });
    const all = [tab, story('item', { state: 'merged' }), status, quick, free];
    expect(waitText(status, all)).toBe('area busy: contrib.rs (tab)');
    expect(waitText(quick, all)).toBeNull();
    expect(waitText(free, all)).toBe('story limit: 1 running');
    expect(waitText(tab, all)).toBeNull();
  });
});

describe('depDone', () => {
  it('is true for a merged or skipped story only', () => {
    const all = [story('a', { state: 'merged' }), story('b', { skipped: true }), story('c', { state: 'coding' })];
    expect(depDone('a', all)).toBe(true);
    expect(depDone('b', all)).toBe(true);
    expect(depDone('c', all)).toBe(false);
    expect(depDone('x', all)).toBe(false);
  });
});
