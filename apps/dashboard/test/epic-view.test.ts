import { describe, expect, it } from 'vitest';
import type { EpicStory, TaskState } from '@ai-factory/shared';
import { cardTone, graphEdges, storyChain, storySteps } from '../src/epic-view';

const story = (key: string, dependsOn: string[] = [], o: { state?: TaskState | null; areas?: string[] } = {}) => ({
  key,
  title: key,
  body: '',
  acceptance: [],
  dependsOn,
  areas: o.areas ?? [],
  state: o.state ?? null,
  skipped: false,
});

const EPIC_75: (EpicStory & { state: TaskState | null; skipped: boolean })[] = [
  story('fix'),
  story('layers', ['fix']),
  story('workflows', ['layers']),
  story('store', ['layers']),
  story('others', ['layers']),
  story('comments', ['workflows', 'store', 'others']),
];

describe('storySteps', () => {
  it('puts a story one step after its latest dependency, in plan order', () => {
    expect(storySteps(EPIC_75).map((c) => c.map((s) => s.key))).toEqual([
      ['fix'],
      ['layers'],
      ['workflows', 'store', 'others'],
      ['comments'],
    ]);
  });

  it('puts the stories with no dependencies in the first step', () => {
    expect(storySteps([story('a'), story('b'), story('c', ['a'])]).map((c) => c.map((s) => s.key))).toEqual([
      ['a', 'b'],
      ['c'],
    ]);
  });
});

describe('storyChain', () => {
  it('has the story, all its dependencies and all stories that depend on it', () => {
    expect([...storyChain('store', EPIC_75)].sort()).toEqual(['comments', 'fix', 'layers', 'store']);
  });
});

describe('graphEdges', () => {
  it('marks an edge from a merged story as done and adds a dashed edge for a common area', () => {
    const stories = [
      story('a', [], { state: 'merged' }),
      story('b', ['a'], { state: 'coding', areas: ['src/db'] }),
      story('c', ['a'], { areas: ['src/db/store.ts'] }),
    ];
    expect(graphEdges(stories)).toEqual([
      { from: 'a', to: 'b', kind: 'done' },
      { from: 'a', to: 'c', kind: 'done' },
      { from: 'b', to: 'c', kind: 'area', areas: ['src/db/store.ts'] },
    ]);
  });
});

describe('cardTone', () => {
  it('gives one tone for each kind of story state', () => {
    expect(cardTone({ state: 'merged', skipped: false })).toBe('done');
    expect(cardTone({ state: 'coding', skipped: false })).toBe('live');
    expect(cardTone({ state: 'spec_review', skipped: false })).toBe('person');
    expect(cardTone({ state: 'pr_closed', skipped: false })).toBe('ended');
    expect(cardTone({ state: null, skipped: false })).toBe('idle');
    expect(cardTone({ state: null, skipped: true })).toBe('skipped');
  });
});
