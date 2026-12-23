import { describe, expect, it } from 'vitest';
import type { RunDto, StateLogEntryDto, TaskState } from '@ai-factory/shared';
import { activeMs, hasPersonWait, rowTotals, runRows, stateRow, timeScale, timeTicks } from '../src/timeline';

const at = (hhmm: string, day = 21) => `2026-11-${day}T${hhmm}:00.000Z`;
const log = (...entries: [TaskState, string][]): StateLogEntryDto[] => entries.map(([state, a]) => ({ state, at: a }));

describe('stateRow', () => {
  it('drops the first queued time and ends at the merge', () => {
    const row = stateRow(
      'fix',
      log(['queued', at('18:22')], ['spec_running', at('18:30')], ['coding', at('18:40')], ['merged', at('19:06')]),
      0,
    );
    expect(row.spans.map((s) => [s.kind, s.title])).toEqual([
      ['work', 'Spec'],
      ['work', 'Coding'],
    ]);
    expect(row.end?.state).toBe('merged');
    expect(activeMs(row)).toBe(36 * 60_000);
  });

  it('counts the review of the epic PR and the plan review as the time of a person', () => {
    const row = stateRow(
      'epic',
      log(
        ['spec_running', at('17:24')],
        ['spec_review', at('17:27')],
        ['stories_running', at('18:22')],
        ['pr_ready', at('20:45')],
        ['merged', at('04:08', 22)],
      ),
      0,
    );
    expect(row.spans.map((s) => s.kind)).toEqual(['work', 'person', 'stories', 'person']);
    expect(rowTotals(row)).toEqual({ wallMs: (10 * 60 + 44) * 60_000, personMs: (55 + 7 * 60 + 23) * 60_000 });
  });

  it('counts the wait for the PR review of a task as the time of a person', () => {
    const row = stateRow(
      'task',
      log(['coding', at('05:00')], ['pr_checks', at('06:40')], ['pr_ready', at('06:51')], ['merged', at('07:45')]),
      0,
    );
    expect(row.spans.map((s) => s.kind)).toEqual(['work', 'work', 'person']);
    expect(rowTotals(row).personMs).toBe(54 * 60_000);
  });

  it('ends the wait for an open PR now', () => {
    const now = Date.parse(at('19:00'));
    const row = stateRow('a', log(['pr_ready', at('18:00')]), now);
    expect(row.spans).toEqual([{ kind: 'person', title: 'PR ready', from: Date.parse(at('18:00')), to: now }]);
  });

  it('ends an open span now', () => {
    const now = Date.parse(at('19:00'));
    const row = stateRow('a', log(['coding', at('18:00')]), now);
    expect(row.spans[0]?.to).toBe(now);
    expect(row.end).toBeNull();
  });
});

describe('hasPersonWait', () => {
  it('is true for a wait for the PR review or the spec review', () => {
    expect(hasPersonWait(log(['coding', at('18:00')], ['pr_ready', at('19:00')]))).toBe(true);
    expect(hasPersonWait(log(['spec_review', at('18:00')], ['coding', at('19:00')]))).toBe(true);
  });

  it('is false when no state waits for a person', () => {
    const history = log(
      ['queued', at('18:00')],
      ['coding', at('18:10')],
      ['pr_checks', at('19:00')],
      ['merged', at('19:10')],
    );
    expect(hasPersonWait(history)).toBe(false);
  });
});

describe('timeScale', () => {
  const rows = [
    stateRow('epic', log(['stories_running', at('18:00')], ['pr_ready', at('19:00')], ['merged', at('03:00', 22)]), 0),
    stateRow('a', log(['coding', at('18:00')], ['merged', at('19:00')]), 0),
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
    expect(timeScale([stateRow('epic', [], 0)], { minBreakMs: 1, breakShare: 0 })).toBeNull();
  });
});

describe('runRows', () => {
  const run = (role: RunDto['role'], state: RunDto['state'], from: string, to: string | null, round = 0) => ({
    role,
    step: role,
    round,
    state,
    startedAt: at(from),
    finishedAt: to && at(to),
  });

  it('gives a row for each role that ran, in the pipeline order, and marks a failed run', () => {
    const now = Date.parse(at('12:00'));
    const rows = runRows(
      [
        run('review', 'succeeded', '10:30', '10:40'),
        run('code', 'failed', '10:00', '10:20'),
        run('spec', 'succeeded', '09:00', '09:10'),
        run('code', 'running', '11:00', null, 1),
      ],
      now,
    );
    expect(rows.map((r) => r.key)).toEqual(['spec', 'code', 'review']);
    expect(rows[1]?.spans.map((s) => [s.kind, s.title])).toEqual([
      ['failed', 'code · round 0 · failed'],
      ['work', 'code · round 1 · running'],
    ]);
    expect(rows[1]?.spans[1]?.to).toBe(now);
  });
});
