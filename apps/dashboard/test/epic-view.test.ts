import { describe, expect, it } from 'vitest';
import type { EpicStory, StateLogEntryDto, TaskState } from '@ai-factory/shared';
import {
  activeMs,
  cardTone,
  epicTotals,
  graphEdges,
  storyChain,
  storySteps,
  timeScale,
  timeTicks,
  timelineRow,
} from '../src/epic-view';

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

const at = (hhmm: string, day = 21) => `2026-11-${day}T${hhmm}:00.000Z`;
const log = (...entries: [TaskState, string][]): StateLogEntryDto[] => entries.map(([state, a]) => ({ state, at: a }));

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

describe('timelineRow', () => {
  it('drops the first queued time and ends at the merge', () => {
    const row = timelineRow(
      'fix',
      log(['queued', at('18:22')], ['spec_running', at('18:30')], ['coding', at('18:40')], ['merged', at('19:06')]),
      false,
      0,
    );
    expect(row.spans.map((s) => [s.kind, s.state])).toEqual([
      ['work', 'spec_running'],
      ['work', 'coding'],
    ]);
    expect(row.end?.state).toBe('merged');
    expect(activeMs(row)).toBe(36 * 60_000);
  });

  it('counts the review of the epic PR and the plan review as the time of a person', () => {
    const row = timelineRow(
      'epic',
      log(
        ['spec_running', at('17:24')],
        ['spec_review', at('17:27')],
        ['stories_running', at('18:22')],
        ['pr_ready', at('20:45')],
        ['merged', at('04:08', 22)],
      ),
      true,
      0,
    );
    expect(row.spans.map((s) => s.kind)).toEqual(['work', 'person', 'stories', 'person']);
    expect(epicTotals(row)).toEqual({ wallMs: (10 * 60 + 44) * 60_000, personMs: (55 + 7 * 60 + 23) * 60_000 });
  });

  it('ends an open span now', () => {
    const now = Date.parse(at('19:00'));
    const row = timelineRow('a', log(['coding', at('18:00')]), false, now);
    expect(row.spans[0]?.to).toBe(now);
    expect(row.end).toBeNull();
  });
});

describe('timeScale', () => {
  const rows = [
    timelineRow(
      'epic',
      log(['stories_running', at('18:00')], ['pr_ready', at('19:00')], ['merged', at('03:00', 22)]),
      true,
      0,
    ),
    timelineRow('a', log(['coding', at('18:00')], ['merged', at('19:00')]), false, 0),
  ];
  const scale = timeScale(rows, { minBreakMs: 60 * 60_000, breakShare: 0.1 });

  it('hides a long time with no work in a break of a fixed width', () => {
    expect(scale?.breaks).toEqual([{ from: Date.parse(at('19:05')), to: Date.parse(at('02:55', 22)) }]);
    expect(scale?.x(Date.parse(at('18:00')))).toBe(0);
    expect(scale?.x(Date.parse(at('03:00', 22)))).toBe(1);
    expect(scale?.x(Date.parse(at('19:00')))).toBeCloseTo(60 / 77);
  });

  it('shows no tick in a break', () => {
    const ticks = timeTicks(scale as NonNullable<typeof scale>, 8).map((t) => new Date(t).toISOString());
    expect(ticks.length).toBeGreaterThan(0);
    for (const t of ticks) expect(t < at('19:05') || t > at('02:55', 22)).toBe(true);
  });

  it('gives no scale for an epic with no history', () => {
    expect(timeScale([timelineRow('epic', [], true, 0)], { minBreakMs: 1, breakShare: 0 })).toBeNull();
  });
});
