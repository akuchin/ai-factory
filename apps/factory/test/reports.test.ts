import { describe, expect, it } from 'vitest';
import { parsePeriod, parsePeriodEdge, type TaskState } from '@ai-factory/shared';
import type { CodeRunFact, FactTask, PrRoundFact, StateLogRow } from '../src/domain/report-facts';
import { lastLabeledAt } from '../src/github/github';
import { buildFlowReport, timeStats } from '../src/reports/flow';

const now = new Date(2026, 10, 15, 12, 0, 0);
const H = 3_600_000;
const at = (hours: number) => new Date(now.getTime() + hours * H);

describe('period', () => {
  it('reads a time before now', () => {
    expect(parsePeriodEdge('-14 days', 'from', now)).toEqual(new Date(2026, 10, 1, 12));
    expect(parsePeriodEdge('-2 months', 'from', now)).toEqual(new Date(2026, 8, 15, 12));
    expect(parsePeriodEdge('3w', 'from', now)).toEqual(new Date(2026, 9, 25, 12));
    expect(parsePeriodEdge('-1y', 'from', now)).toEqual(new Date(2025, 10, 15, 12));
    expect(parsePeriodEdge('-12 h', 'from', now)).toEqual(new Date(2026, 10, 15, 0));
  });

  it('reads a date as the start or the end of the day', () => {
    expect(parsePeriodEdge('2026-11-01', 'from', now)).toEqual(new Date(2026, 10, 1));
    expect(parsePeriodEdge('2026-11-01', 'to', now)).toEqual(new Date(2026, 10, 1, 23, 59, 59, 999));
    expect(parsePeriodEdge('today', 'from', now)).toEqual(new Date(2026, 10, 15));
    expect(parsePeriodEdge('', 'to', now)).toEqual(now);
  });

  it('refuses a text that is not a date', () => {
    expect(parsePeriodEdge('-2 m', 'from', now)).toBeNull();
    expect(parsePeriodEdge('2026-02-31', 'from', now)).toBeNull();
    expect(parsePeriodEdge('last week', 'from', now)).toBeNull();
    expect(parsePeriod('-1 days', '-3 days', now)).toEqual({
      ok: false,
      error: 'The start of the period is after its end.',
    });
  });
});

describe('timeStats', () => {
  it('gives the median and the maximum', () => {
    expect(timeStats([])).toEqual({ count: 0, medianMs: null, maxMs: null });
    expect(timeStats([5, 1, 3])).toEqual({ count: 3, medianMs: 3, maxMs: 5 });
    expect(timeStats([4, 1, 3, 10])).toEqual({ count: 4, medianMs: 3.5, maxMs: 10 });
  });
});

describe('lastLabeledAt', () => {
  it('takes the last "labeled" event of the label before the task', () => {
    const events = [
      { event: 'labeled', label: { name: 'factory' }, created_at: '2026-11-01T10:00:00Z' },
      { event: 'unlabeled', label: { name: 'factory' }, created_at: '2026-11-02T10:00:00Z' },
      { event: 'labeled', label: { name: 'bug' }, created_at: '2026-11-03T10:00:00Z' },
      { event: 'labeled', label: { name: 'factory' }, created_at: '2026-11-04T10:00:00Z' },
      { event: 'labeled', label: { name: 'factory' }, created_at: '2026-11-09T10:00:00Z' },
    ];
    expect(lastLabeledAt(events, 'factory', new Date('2026-11-05T00:00:00Z'))).toEqual(
      new Date('2026-11-04T10:00:00Z'),
    );
    expect(lastLabeledAt(events, 'other', new Date('2026-11-05T00:00:00Z'))).toBeNull();
  });
});

function task(id: number, p: Partial<FactTask> = {}): FactTask {
  return {
    id,
    repo: 'o/r',
    tracker: 'github',
    issueKey: String(id),
    issueNumber: id,
    title: `Task ${id}`,
    state: 'pr_ready',
    createdAt: at(-100),
    labeledAt: null,
    prNumber: null,
    prUrl: null,
    prMergedAt: null,
    prClosedAt: null,
    prRound: 0,
    specApprovedBy: null,
    costUsd: 0,
    ...p,
  };
}

function log(taskId: number, rows: [TaskState, string | null, number][]): StateLogRow[] {
  return rows.map(([state, step, h]) => ({ taskId, state, step, at: at(h) }));
}

const report = (tasks: FactTask[], rows: StateLogRow[], from = at(-48), to = now) =>
  buildFlowReport({ repo: null, from, to, now, tasks, log: rows, logSince: at(-1000), openPrs: 0, spendUsd: 0 });

describe('buildFlowReport', () => {
  it('measures the lead time from the label to the merge, with the PR wait', () => {
    const r = report(
      [
        task(1, { labeledAt: at(-30), prMergedAt: at(-2), prNumber: 7 }),
        task(2, { createdAt: at(-20), prMergedAt: at(-1) }),
        task(3, { labeledAt: at(-90), prMergedAt: at(-60) }),
        task(4, { prClosedAt: at(-5) }),
      ],
      log(1, [
        ['queued', null, -29],
        ['pr_ready', null, -10],
      ]),
    );
    expect(r.leadTime.stats).toEqual({ count: 2, medianMs: 23.5 * H, maxMs: 28 * H });
    expect(r.leadTime.slowest.map((x) => x.taskId)).toEqual([1, 2]);
    expect(r.leadTime.slowest[0]).toMatchObject({ leadMs: 28 * H, toPrMs: 20 * H, prWaitMs: 8 * H });
    expect(r.leadTime.slowest[1]).toMatchObject({ leadMs: 19 * H, toPrMs: null, prWaitMs: null });
    expect(r.leadTime.prWait).toEqual({ count: 1, medianMs: 8 * H, maxMs: 8 * H });
    expect(r.leadTime.closedUnmerged).toBe(1);
  });

  it('splits the lead time into stages, only for the tasks with a full state log', () => {
    const r = report(
      [task(1, { labeledAt: at(-30), prMergedAt: at(-2) }), task(2, { labeledAt: at(-30), prMergedAt: at(-2) })],
      [
        ...log(1, [
          ['queued', null, -29],
          ['spec_running', 'spec', -28],
          ['spec_review', 'spec', -26],
          ['coding', 'code', -20],
          ['reviewing', 'review', -15],
          ['failed', 'review', -14],
          ['reviewing', 'review', -12],
          ['pr_ready', null, -10],
          ['merged', null, -2],
        ]),
        ...log(2, [['pr_ready', null, -10]]),
      ],
    );
    expect(r.leadTime.stages).toEqual({
      tasks: 1,
      totalMs: { queue: 2 * H, spec: 2 * H, spec_review: 6 * H, code: 8 * H, blocked: 2 * H, pr_review: 8 * H },
    });
  });

  it('counts the wait for the CI checks as code, and only the wait for a person as PR review', () => {
    const r = report(
      [task(1, { labeledAt: at(-30), prMergedAt: at(-2) })],
      log(1, [
        ['queued', null, -30],
        ['coding', 'code', -20],
        ['pr_checks', null, -12],
        ['pr_ready', null, -9],
        ['merged', null, -2],
      ]),
    );
    expect(r.leadTime.stages.totalMs).toMatchObject({ code: 11 * H, pr_review: 7 * H });
    expect(r.leadTime.slowest[0]).toMatchObject({ toPrMs: 21 * H, prWaitMs: 7 * H });
  });

  it('gives the median lead time of each bucket of the period', () => {
    const r = report(
      [
        task(1, { createdAt: at(-30), prMergedAt: at(-40) }),
        task(2, { createdAt: at(-30), prMergedAt: at(-2) }),
        task(3, { createdAt: at(-10), prMergedAt: at(-1) }),
      ],
      [],
      at(-72),
    );
    expect(r.leadTime.trend.bucketDays).toBe(1);
    expect(r.leadTime.trend.points.map((p) => [p.count, p.leadMs])).toEqual([
      [0, null],
      [1, 0],
      [2, 18.5 * H],
    ]);
    const long = report([], [], at(-24 * 90));
    expect(long.leadTime.trend).toMatchObject({ bucketDays: 7 });
    expect(long.leadTime.trend.points).toHaveLength(13);
  });

  it('gives the cost of the merged tasks and the spend of the period', () => {
    const r = buildFlowReport({
      repo: null,
      from: at(-48),
      to: now,
      now,
      tasks: [
        task(1, { prMergedAt: at(-2), costUsd: 3 }),
        task(2, { prMergedAt: at(-2), costUsd: 1 }),
        task(3, { costUsd: 7 }),
      ],
      log: [],
      logSince: null,
      openPrs: 0,
      spendUsd: 12,
    });
    expect(r.cost).toEqual({ spendUsd: 12, perMergedPr: { medianUsd: 2, maxUsd: 3, totalUsd: 4 } });
  });

  it('counts a new spec version after the triage of a PR review as rework', () => {
    const r = report(
      [task(1, { state: 'coding' })],
      log(1, [
        ['spec_running', 'spec', -40],
        ['pr_ready', null, -30],
        ['coding', 'triage', -20],
        ['spec_running', 'spec', -19],
      ]),
    );
    expect(r.rework.totals).toMatchObject({ pr_review: 1, request_changes: 0 });
  });

  it('counts the spec approvals and the PR rounds of the merged tasks', () => {
    const merged = { prMergedAt: at(-2) };
    const r = report(
      [
        task(1, { ...merged, prRound: 0, specApprovedBy: 'no_questions' }),
        task(2, { ...merged, prRound: 2, specApprovedBy: 'person' }),
        task(3, { ...merged, prRound: 1, specApprovedBy: 'timeout' }),
        task(4, { ...merged, prRound: 3, specApprovedBy: null }),
        task(5, { prRound: 5, specApprovedBy: 'auto' }),
      ],
      [],
    );
    expect(r.automation.specApprovals).toEqual({ person: 1, auto: 0, no_questions: 1, timeout: 1, unknown: 1 });
    expect(r.automation.prRounds).toEqual({ median: 1.5, max: 3, tasksWithRounds: 3 });
  });

  it('measures the spec review waits that ended in the period, and the waits now', () => {
    const r = report(
      [task(1, { state: 'coding' }), task(2, { state: 'spec_review' })],
      [
        ...log(1, [
          ['spec_running', 'spec', -60],
          ['spec_review', 'spec', -55],
          ['spec_running', 'spec', -50],
          ['spec_review', 'spec', -40],
          ['spec_running', 'spec', -30],
          ['spec_review', 'spec', -29],
          ['coding', 'code', -27],
        ]),
        ...log(2, [
          ['spec_running', 'spec', -6],
          ['spec_review', 'spec', -5],
        ]),
      ],
    );
    expect(r.specReview.stats).toEqual({ count: 2, medianMs: 6 * H, maxMs: 10 * H });
    expect(r.specReview).toMatchObject({ waitingNow: 1, longestWaitMs: 5 * H });
  });

  it('counts the spec rework by cause', () => {
    const r = report(
      [task(1, { state: 'coding' }), task(2, { state: 'coding' }), task(3, { state: 'coding' })],
      [
        ...log(1, [
          ['queued', null, -40],
          ['spec_running', 'spec', -39],
          ['spec_review', 'spec', -38],
          ['spec_running', 'spec', -37],
          ['failed', 'spec', -36],
          ['spec_running', 'spec', -35],
          ['spec_review', 'spec', -34],
          ['coding', 'code', -33],
          ['needs_spec_change', 'code', -32],
          ['spec_running', 'spec', -31],
          ['stopped', 'spec', -30],
          ['spec_running', 'spec', -29],
        ]),
        ...log(2, [
          ['failed', 'pipeline', -20],
          ['spec_running', 'spec', -19],
        ]),
        ...log(3, [
          ['spec_review', 'spec', -80],
          ['spec_running', 'spec', -70],
          ['coding', 'code', -10],
        ]),
      ],
    );
    expect(r.rework.totals).toEqual({ request_changes: 1, spec_change: 1, pr_review: 0, retry_failed: 1 });
    expect(r.rework.tasksWithSpecRuns).toBe(2);
    expect(r.rework.tasksWithRework).toBe(1);
  });
});

describe('reworkPerTask', () => {
  const merged = (id: number, p: Partial<FactTask> = {}) => task(id, { prMergedAt: at(-2), ...p });
  const work = (tasks: FactTask[], rows: StateLogRow[], codeRuns: CodeRunFact[] = [], prRounds: PrRoundFact[] = []) =>
    buildFlowReport({
      repo: null,
      from: at(-48),
      to: now,
      now,
      tasks,
      log: rows,
      logSince: at(-1000),
      openPrs: 0,
      spendUsd: 0,
      codeRuns,
      prRounds,
    }).reworkPerTask;
  const run = (taskId: number, prRound: number, round: number, checkBlocking = false): CodeRunFact => ({
    taskId,
    prRound,
    round,
    checkBlocking,
  });
  const plain = log(1, [
    ['queued', null, -40],
    ['spec_running', 'spec', -39],
    ['spec_review', 'spec', -38],
    ['coding', 'code', -37],
    ['pr_ready', null, -30],
  ]);

  it('counts a task with no rework', () => {
    const w = work([merged(1)], plain);
    expect(w.base).toBe(1);
    expect(w.tasksWithLog).toBe(1);
    expect(w.specIterations).toEqual({
      tasks: 1,
      mean: 1,
      median: 1,
      max: 1,
      firstRun: 1,
    });
    expect(w.specReturns).toEqual({
      tasks: 1,
      mean: 0,
      median: 0,
      max: 0,
      tasksWithReturns: 0,
    });
    expect(w.fixRounds).toMatchObject({
      mean: 0,
      tasksWithRounds: 0,
      byCause: { review_qa: 0, check: 0 },
    });
    expect(w.prRounds).toMatchObject({ mean: 0, tasksWithRounds: 0 });
    expect(w.noRework).toBe(1);
  });

  it('counts "Request changes" as an iteration, and a retry after Stop as none', () => {
    const w = work(
      [merged(1)],
      log(1, [
        ['queued', null, -40],
        ['spec_running', 'spec', -39],
        ['spec_review', 'spec', -38],
        ['spec_running', 'spec', -37],
        ['stopped', 'spec', -36],
        ['spec_running', 'spec', -35],
        ['spec_review', 'spec', -34],
        ['coding', 'code', -33],
        ['spec_running', 'spec', -32],
      ]),
    );
    expect(w.specIterations).toMatchObject({ mean: 2, max: 2, firstRun: 0 });
    expect(w.noRework).toBe(0);
  });

  it('counts a return to the spec, and not the spec run after it', () => {
    const w = work(
      [merged(1)],
      log(1, [
        ['queued', null, -40],
        ['spec_running', 'spec', -39],
        ['spec_review', 'spec', -38],
        ['coding', 'code', -37],
        ['needs_spec_change', 'code', -36],
        ['spec_running', 'spec', -35],
        ['spec_review', 'spec', -34],
        ['coding', 'code', -33],
      ]),
    );
    expect(w.specReturns).toMatchObject({ mean: 1, tasksWithReturns: 1 });
    expect(w.specIterations).toMatchObject({ mean: 1, firstRun: 1 });
    expect(w.noRework).toBe(0);
  });

  it('counts the fix rounds once, with their cause', () => {
    const w = work([merged(1)], plain, [
      run(1, 0, 0),
      run(1, 0, 1),
      run(1, 0, 1),
      run(1, 0, 1, true),
      run(1, 0, 2),
      run(1, 1, 1),
      run(1, 2, 0, true),
      run(1, 2, 1),
    ]);
    expect(w.fixRounds).toMatchObject({
      tasks: 1,
      mean: 4,
      tasksWithRounds: 1,
      byCause: { review_qa: 1, check: 3 },
    });
    expect(w.noRework).toBe(0);
  });

  it('counts the PR rounds of the period by kind', () => {
    const row = (
      route: PrRoundFact['route'],
      syncResult: PrRoundFact['syncResult'] = null,
      passed: boolean | null = null,
    ) => ({
      taskId: 1,
      route,
      syncResult,
      syncCheckPassed: passed,
    });
    const w = work(
      [merged(1, { prRound: 3 }), merged(2, { prRound: 0 })],
      plain,
      [],
      [
        row('code'),
        row('spec'),
        row('reply', 'up_to_date'),
        row('reply', 'conflict'),
        row('reply', 'merged', false),
        row('reply', 'merged', true),
        row(null),
      ],
    );
    expect(w.prRounds.byKind).toEqual({
      code: 1,
      spec: 1,
      reply: 2,
      conflict: 1,
      fix_check: 1,
      none: 1,
    });
    expect(w.prRounds).toMatchObject({
      tasks: 2,
      mean: 1.5,
      median: 1.5,
      max: 3,
      tasksWithRounds: 1,
    });
  });

  it('counts the story runs for the epic, and the epic once', () => {
    const w = work([merged(5, { title: 'Epic' })], [], [run(5, 0, 1), run(5, 0, 1), run(5, 0, 0)]);
    expect(w.base).toBe(1);
    expect(w.fixRounds).toMatchObject({
      tasks: 1,
      mean: 1,
      byCause: { review_qa: 1, check: 0 },
    });
  });

  it('leaves a task with no state log out of the log counts', () => {
    const w = work([merged(1, { prRound: 1 })], [], [run(1, 0, 1)]);
    expect(w.base).toBe(1);
    expect(w.tasksWithLog).toBe(0);
    expect(w.specIterations).toMatchObject({
      tasks: 0,
      mean: null,
      firstRun: 0,
    });
    expect(w.specReturns.tasks).toBe(0);
    expect(w.fixRounds.tasks).toBe(1);
    expect(w.prRounds.tasks).toBe(1);
    expect(w.noRework).toBe(0);
  });
});
