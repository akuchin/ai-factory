import { describe, expect, it } from 'vitest';
import type { TaskDto } from '@ai-factory/shared';
import { epicOpenKey } from '../src/epic';
import { boardSummary, buildLanes, columnCounts, columnOf, laneChip, laneOpen } from '../src/lanes';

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
