import { describe, expect, it } from 'vitest';
import type { TaskDto } from '@ai-factory/shared';
import { epicOpenKey } from '../src/epic';
import {
  boardSummary,
  buildLanes,
  columnCounts,
  columnOf,
  laneChip,
  laneOpen,
  epicSegments,
  laneCost,
  laneBranch,
  collapsedLine,
  visibleCards,
} from '../src/lanes';

let n = 0;
const task = (o: Partial<TaskDto> = {}): TaskDto =>
  ({
    id: ++n + 1000,
    kind: 'task',
    epicId: null,
    state: 'coding',
    stepState: null,
    activeRunStartedAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...o,
  }) as TaskDto;
const epic = (o: Partial<TaskDto> = {}) => task({ kind: 'epic', state: 'stories_running', ...o });
const story = (e: TaskDto, o: Partial<TaskDto> = {}) => task({ kind: 'story', epicId: e.id, ...o });
const ids = (items: { task: TaskDto }[]) => items.map((i) => i.task.id);

describe('buildLanes', () => {
  it('sorts the epic lanes oldest first and puts the Tasks lane last (T1)', () => {
    const newer = epic({ id: 1, createdAt: '2026-02-01T00:00:00Z' });
    const older = epic({ id: 2, createdAt: '2026-01-01T00:00:00Z' });
    const t = task();
    const lanes = buildLanes([newer, t, older], []);
    expect(lanes.map((l) => l.epic?.id ?? null)).toEqual([2, 1, null]);
    expect(lanes[2]!.kind).toBe('tasks');
  });

  it('handles an unknown epic, attention tasks, and an empty Tasks lane (T2)', () => {
    const orphan = story(epic(), { epicId: 999 });
    const needs = task({ state: 'failed' });
    const lanes = buildLanes([orphan], [needs]);
    expect(lanes).toHaveLength(1);
    expect(ids(lanes[0]!.cells.coding)).toEqual([orphan.id]);
    expect(buildLanes([], [needs])).toEqual([]);
  });

  it('maps the states to columns and sorts the stories by ID (T3)', () => {
    expect(columnOf({ state: 'queued', stepState: null })).toBe('queued');
    expect(columnOf({ state: 'spec_running', stepState: null })).toBe('spec');
    expect(columnOf({ state: 'spec_review', stepState: null })).toBe('spec');
    expect(columnOf({ state: 'coding', stepState: null })).toBe('coding');
    expect(columnOf({ state: 'reviewing', stepState: null })).toBe('reviewing');
    expect(columnOf({ state: 'failed', stepState: 'reviewing' })).toBe('reviewing');
    const e = epic();
    const s2 = story(e, { id: 12 });
    const s1 = story(e, { id: 11 });
    expect(ids(buildLanes([e, s2, s1], [])[0]!.cells.coding)).toEqual([11, 12]);
  });

  it('gives the epic a card only outside the story phase (T4)', () => {
    const running = buildLanes([epic()], [])[0]!;
    expect(columnCounts([running]).coding).toBe(0);
    const planning = epic({ state: 'spec_running' });
    const card = buildLanes([planning], [])[0]!.cells.spec[0]!;
    expect(card.epic).toBe(true);
    expect(buildLanes([], [epic({ state: 'epic_blocked' })])[0]!.cells.coding).toEqual([]);
    const stopped = epic({ state: 'stopped', stepState: 'stories_running' });
    expect(buildLanes([], [stopped])[0]!.cells.coding).toEqual([]);
  });

  it('sets the tone of the cards that need a person (T5)', () => {
    const e = epic();
    const failed = story(e, { state: 'failed', stepState: 'reviewing' });
    const review = story(e, { state: 'spec_review' });
    const ok = story(e);
    const [lane] = buildLanes([e, ok], [failed, review]);
    expect(lane!.cells.reviewing[0]!.tone).toBe('failed');
    expect(lane!.cells.spec[0]!.tone).toBe('waits');
    expect(lane!.cells.coding[0]!.tone).toBeNull();
  });

  it('counts the cards (T6)', () => {
    const e = epic();
    const p = epic({ state: 'spec_running' });
    const lanes = buildLanes([e, story(e), story(e), p, task()], []);
    expect(columnCounts(lanes)).toEqual({ queued: 0, spec: 1, coding: 3, reviewing: 0 });
    expect(boardSummary(lanes)).toEqual({ epics: 2, stories: 2, tasks: 1 });
  });
});

describe('laneOpen', () => {
  const store = (v?: string) => ({ getItem: () => v ?? null });
  const e = epic({ id: 5 });

  it('opens for work or for a person (T7)', () => {
    expect(laneOpen(e, [story(e, { activeRunStartedAt: 'x' })], store())).toBe(true);
    expect(laneOpen(e, [story(e, { state: 'spec_review' })], store())).toBe(true);
    expect(laneOpen(epic({ activeRunStartedAt: 'x' }), [], store())).toBe(true);
  });

  it('uses the stored value, else closed (T7)', () => {
    expect(laneOpen(e, [], store('open'))).toBe(true);
    expect(laneOpen(e, [], store('closed'))).toBe(false);
    expect(laneOpen(e, [], store())).toBe(false);
    expect(laneOpen(e, [], null)).toBe(false);
    expect(
      laneOpen(e, [], {
        getItem: () => {
          throw new Error('x');
        },
      }),
    ).toBe(false);
  });

  it('reads the key of the epic rows', () => {
    const keys: string[] = [];
    laneOpen(e, [], {
      getItem: (k) => {
        keys.push(k);
        return null;
      },
    });
    expect(keys).toEqual([epicOpenKey(5)]);
  });
});

describe('laneChip', () => {
  it('names the epic states (T8)', () => {
    expect(laneChip({ state: 'stories_running' })).toBe('Stories running');
    expect(laneChip({ state: 'epic_blocked' })).toBe('Blocked');
    expect(laneChip({ state: 'spec_running' })).toBe('Plan in progress');
    expect(laneChip({ state: 'coding' })).toBe('Coding');
  });
});

describe('wait text of a queued story', () => {
  const plan = (dependsOn: string[], areas: string[] = [], skipped = false) => ({ dependsOn, areas, skipped });
  const st = (e: TaskDto, key: string, p: ReturnType<typeof plan> | null, o: Partial<TaskDto> = {}) =>
    story(e, { storyKey: key, storyPlan: p, ...o });
  const waitOf = (all: TaskDto[], id: number) =>
    buildLanes(
      all.filter((t) => t.state !== 'merged'),
      [],
      all,
    )
      .flatMap((l) => Object.values(l.cells).flat())
      .find((c) => c.task.id === id)!.wait;

  it('says "after <key>" for a dependency that runs', () => {
    const e = epic();
    const a = st(e, 'a', plan([]));
    const b = st(e, 'b', plan(['a']), { state: 'queued' });
    expect(waitOf([e, a, b], b.id)).toBe('after a');
  });

  it('counts a merged dependency that is only in the full list as done', () => {
    const e = epic();
    const a = st(e, 'a', plan([], ['x.ts']), { state: 'merged' });
    const b = st(e, 'b', plan(['a']), { state: 'queued' });
    expect(waitOf([e, a, b], b.id)).not.toContain('after');
    const c = st(e, 'c', plan([], ['x.ts']));
    const d = st(e, 'd', plan(['a'], ['x.ts']), { state: 'queued' });
    expect(waitOf([e, a, c, d], d.id)).toBe('area busy: x.ts (c)');
  });

  it('counts a skipped dependency as done', () => {
    const e = epic();
    const a = st(e, 'a', plan([], [], true), { state: 'cancelled' });
    const b = st(e, 'b', plan(['a']), { state: 'queued' });
    expect(waitOf([e, a, b], b.id)).not.toContain('after');
  });

  it('gives null to a running story, an epic, a usual task, and a story with no plan', () => {
    const e = epic();
    const a = st(e, 'a', plan([]));
    const b = st(e, 'b', null, { state: 'queued' });
    const t = task();
    const lanes = buildLanes([e, a, b, t], []);
    const waits = lanes.flatMap((l) => Object.values(l.cells).flat()).map((c) => c.wait);
    expect(waits.every((w) => w === null)).toBe(true);
  });
});

describe('lane header and card limit', () => {
  it('maps story states to segment kinds in input order', () => {
    const e = epic();
    const states = ['merged', 'coding', 'failed', 'queued', 'cancelled', 'spec_running'] as const;
    const segs = epicSegments(states.map((state) => story(e, { state })));
    expect(segs.map((s) => s.kind)).toEqual(['merged', 'running', 'failed', 'queued', 'ended', 'running']);
  });
  it('sums the cost', () => {
    const e = epic({ costUsd: 1.5 });
    expect(laneCost(e, [story(e, { costUsd: 0.25 }), story(e, { costUsd: 0.5 })])).toBe(2.25);
    expect(laneCost(e, [])).toBe(1.5);
  });
  it('names the branch', () => {
    expect(laneBranch(epic({ branch: 'factory/epic-49', issueNumber: 1 }))).toBe('factory/epic-49');
    expect(laneBranch(epic({ branch: null, issueNumber: 49 }))).toBe('factory/epic-49');
  });
  it('keeps all stories of the epic in Lane.all', () => {
    const e = epic();
    const merged = story(e, { state: 'merged' });
    const live = story(e);
    const other = story(epic());
    const lane = buildLanes([e, live], [], [other, live, merged])[0]!;
    expect(lane.all.map((t) => t.id)).toEqual([live.id, merged.id].sort((a, b) => a - b));
    expect(ids(lane.cells.coding)).toEqual([live.id]);
    const plain = buildLanes([e, live], [])[0]!;
    expect(plain.all).toEqual(plain.stories);
  });
  it('builds the collapsed line', () => {
    const e = epic({ state: 'spec_running' });
    const counts = collapsedLine(buildLanes([e, story(e, { state: 'queued' }), story(e)], [])[0]!);
    expect(counts).toEqual({ kind: 'counts', counts: { queued: 1, spec: 0, coding: 1, reviewing: 0 } });
    const pr = epic({ state: 'reviewing', prNumber: 212, prRound: 1 });
    expect(collapsedLine(buildLanes([pr], [])[0]!)).toEqual({ kind: 'state', text: 'epic PR #212 · review round 1' });
    const r0 = epic({ state: 'reviewing', prNumber: 212, prRound: 0 });
    expect(collapsedLine(buildLanes([r0], [])[0]!)).toEqual({ kind: 'state', text: 'epic PR #212' });
    const np = epic({ state: 'reviewing', prNumber: null });
    expect(collapsedLine(buildLanes([np], [])[0]!)).toEqual({ kind: 'state', text: laneChip(np) });
  });
  const items = (n: number, o: (i: number) => Partial<TaskDto> = () => ({})) =>
    Array.from({ length: n }, (_, i) => {
      const t = task(o(i));
      return { task: t, tone: t.state === 'failed' ? ('failed' as const) : null, epic: false, wait: null };
    });
  it('limits the cards of a column', () => {
    expect(visibleCards(items(3), false)).toMatchObject({ hidden: 0 });
    expect(visibleCards(items(3), false).shown).toHaveLength(3);
    const four = visibleCards(items(4), false);
    expect([four.shown.length, four.hidden]).toEqual([2, 2]);
    expect(visibleCards(items(6), true)).toMatchObject({ hidden: 0 });
    expect(visibleCards(items(6), true).shown).toHaveLength(6);
  });
  it('shows a failed card and a live card first', () => {
    const failed = visibleCards(
      items(5, (i) => (i === 3 ? { state: 'failed' } : {})),
      false,
    );
    expect(failed.shown.some((i) => i.task.state === 'failed')).toBe(true);
    const live = items(4, (i) => (i === 2 ? { activeRunStartedAt: '2026-01-01T00:00:00Z' } : {}));
    expect(visibleCards(live, false).shown.map((i) => i.task.id)).toContain(live[2]!.task.id);
  });
});
