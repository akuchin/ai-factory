import { describe, expect, it } from 'vitest';
import type { TaskDto } from '@ai-factory/shared';
import { epicSummary, groupRows, initialOpen, rowGroup, rowUpdated, type BoardRow } from '../src/epic';

let n = 0;
const task = (o: Partial<TaskDto> = {}): TaskDto =>
  ({ id: ++n + 1000, kind: 'task', epicId: null, state: 'coding', updatedAt: '2026-01-01T00:00:00Z', ...o }) as TaskDto;
const story = (epic: TaskDto, o: Partial<TaskDto> = {}) => task({ kind: 'story', epicId: epic.id, ...o });

const all = () => true;
const RANKS: Record<string, number> = { failed: 0, spec_review: 0, merged: 2 };
const rank = (t: TaskDto) => RANKS[t.state] ?? 1;
const order = (a: BoardRow, b: BoardRow) => rowGroup(a, rank) - rowGroup(b, rank) || rowUpdated(b) - rowUpdated(a);
const ids = (rows: BoardRow[]) => rows.map((r) => (r.kind === 'task' ? r.task.id : r.epic.id));

describe('groupRows', () => {
  it('puts the stories under the epic, in task ID order (T1)', () => {
    const a = task({ id: 1 });
    const e = task({ id: 2, kind: 'epic' });
    const s2 = story(e, { id: 12 });
    const s1 = story(e, { id: 11 });
    const b = task({ id: 3 });
    const rows = groupRows([a, e, s2, s1, b], all, () => 0);
    expect(ids(rows)).toEqual([1, 2, 3]);
    expect((rows[1] as { stories: TaskDto[] }).stories.map((t) => t.id)).toEqual([11, 12]);
  });

  it('sorts an epic by its newest story (T2)', () => {
    const t = task({ updatedAt: '2026-01-02T00:00:00Z' });
    const e = task({ kind: 'epic', updatedAt: '2026-01-01T00:00:00Z' });
    const s = story(e, { updatedAt: '2026-01-03T00:00:00Z' });
    expect(ids(groupRows([t, e, s], all, order))).toEqual([e.id, t.id]);
  });

  it('puts an epic with a story in spec_review in the first group (T2)', () => {
    const e = task({ kind: 'epic' });
    const s = story(e, { state: 'spec_review' });
    expect(rowGroup(groupRows([e, s], all, order)[0]!, rank)).toBe(0);
  });

  it('shows only the matching stories under the epic (T3)', () => {
    const e = task({ kind: 'epic', state: 'stories_running' });
    const bad = story(e, { state: 'failed' });
    const ok = story(e);
    const [row] = groupRows([e, bad, ok], (t) => t.state === 'failed', order) as Extract<BoardRow, { kind: 'epic' }>[];
    expect(row!.epic.id).toBe(e.id);
    expect(row!.stories).toEqual([bad]);
    expect(row!.all).toHaveLength(2);
  });

  it('shows an epic with no matching story (T4)', () => {
    const e = task({ kind: 'epic' });
    const s = story(e, { state: 'merged' });
    const [row] = groupRows([e, s], (t) => t.state === 'coding', order) as Extract<BoardRow, { kind: 'epic' }>[];
    expect(row!.stories).toEqual([]);
  });

  it('shows a running epic as context in the Done table (T7)', () => {
    const e = task({ kind: 'epic', state: 'stories_running' });
    const s = story(e, { state: 'merged' });
    const rows = groupRows([e, s], (t) => t.state === 'merged', order);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'epic', stories: [s] });
  });

  it('counts an epic group as one top row (T8)', () => {
    const e = task({ kind: 'epic', state: 'merged' });
    const rows = groupRows(
      [
        ...Array.from({ length: 6 }, () => task({ state: 'merged' })),
        e,
        ...[1, 2, 3].map(() => story(e, { state: 'merged' })),
      ],
      (t) => t.state === 'merged',
      order,
    );
    expect(rows).toHaveLength(7);
    expect(rows.slice(0, 5)).toHaveLength(5);
  });

  it('keeps a story with an unknown epic as a top row (T9)', () => {
    const s = task({ kind: 'story', epicId: 99999 });
    expect(groupRows([s], all, order)).toEqual([{ kind: 'task', task: s }]);
  });
});

describe('epicSummary', () => {
  it('counts done, total, and the stories that need a person (T5)', () => {
    const e = task({ kind: 'epic' });
    const stories = ['merged', 'merged', 'coding', 'spec_review'].map((state) =>
      story(e, { state: state as TaskDto['state'] }),
    );
    expect(epicSummary(stories)).toEqual({ done: 2, total: 4, needYou: 1 });
  });

  it('counts a skipped story as done, and a skipped merged story one time', () => {
    const e = task({ kind: 'epic' });
    const stories = [
      story(e, { state: 'merged' }),
      story(e, { state: 'cancelled', storyPlan: { skipped: true } as TaskDto['storyPlan'] }),
      story(e, { state: 'merged', storyPlan: { skipped: true } as TaskDto['storyPlan'] }),
      story(e, { state: 'coding' }),
    ];
    expect(epicSummary(stories)).toEqual({ done: 3, total: 4, needYou: 0 });
  });
});

describe('initialOpen (T6)', () => {
  const store = (v: string | null) => ({ getItem: () => v });
  const epic = (state: string) => ({ id: 7, state: state as TaskDto['state'] });
  const calm = [{ state: 'coding' as const }];
  it('opens a running epic and closes a finished one', () => {
    expect(initialOpen(epic('stories_running'), calm, store(null))).toBe(true);
    expect(initialOpen(epic('merged'), calm, store(null))).toBe(false);
    expect(initialOpen(epic('cancelled'), calm, store(null))).toBe(false);
  });
  it('uses the stored choice', () => {
    expect(initialOpen(epic('stories_running'), calm, store('closed'))).toBe(false);
    expect(initialOpen(epic('merged'), calm, store('open'))).toBe(true);
  });
  it('opens for a story that needs a person, also when closed is stored', () => {
    expect(initialOpen(epic('stories_running'), [{ state: 'failed' }], store('closed'))).toBe(true);
  });
  it('uses the default when the storage throws or is missing', () => {
    const bad = {
      getItem: () => {
        throw new Error('no');
      },
    };
    expect(initialOpen(epic('merged'), calm, bad)).toBe(false);
    expect(initialOpen(epic('stories_running'), calm, null)).toBe(true);
  });
});
