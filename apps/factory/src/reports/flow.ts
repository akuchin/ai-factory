import {
  FIX_ROUND_CAUSES,
  LEAD_STAGES,
  PR_ROUND_KINDS,
  REWORK_CAUSES,
  type CountStats,
  type FixRoundCause,
  type FlowReportDto,
  type LeadStage,
  type LeadTimeRow,
  type LeadTrendPoint,
  type PrRoundKind,
  type ReworkCause,
  type TaskState,
  type TimeStats,
} from '@ai-factory/shared';
import type { CodeRunFact, FactTask, PrRoundFact, StateLogRow } from '../domain/report-facts';

interface FlowInput {
  repo: string | null;
  from: Date;
  to: Date;
  now: Date;
  tasks: FactTask[];
  log: StateLogRow[];
  logSince: Date | null;
  openPrs: number;
  spendUsd: number;
  codeRuns?: CodeRunFact[];
  prRounds?: PrRoundFact[];
}

const SLOWEST = 5;
const DAY = 86_400_000;

const STAGE_OF: Record<TaskState, LeadStage> = {
  queued: 'queue',
  spec_running: 'spec',
  coding: 'code',
  reviewing: 'code',
  stories_running: 'code',
  spec_review: 'spec_review',
  needs_spec_change: 'blocked',
  epic_blocked: 'blocked',
  failed: 'blocked',
  stopped: 'blocked',
  cancelled: 'blocked',
  pr_ready: 'pr_review',
  pr_checks: 'pr_review',
  pr_closed: 'pr_review',
  merged: 'pr_review',
};

export function buildFlowReport(input: FlowInput): Omit<FlowReportDto, 'fromText'> {
  const { from, to, now } = input;
  const inPeriod = (d: Date | null): d is Date => d !== null && d >= from && d <= to;
  const logOf = groupLog(input.log);
  const merged = input.tasks.filter((t): t is FactTask & { prMergedAt: Date } => inPeriod(t.prMergedAt));
  const leadRows: LeadTimeRow[] = merged.map((t) => {
    const labeled = t.labeledAt ?? t.createdAt;
    const prReady = logOf.get(t.id)?.find((r) => r.state === 'pr_ready')?.at ?? null;
    return {
      taskId: t.id,
      repo: t.repo,
      tracker: t.tracker,
      issueKey: t.issueKey,
      issueNumber: t.issueNumber,
      title: t.title,
      prNumber: t.prNumber,
      prUrl: t.prUrl,
      mergedAt: t.prMergedAt.toISOString(),
      leadMs: ms(labeled, t.prMergedAt),
      toPrMs: prReady ? ms(labeled, prReady) : null,
      prWaitMs: prReady ? ms(prReady, t.prMergedAt) : null,
    };
  });
  leadRows.sort((a, b) => b.leadMs - a.leadMs);
  const closedUnmerged = input.tasks.filter((t) => !t.prMergedAt && inPeriod(t.prClosedAt)).length;

  const stageTotals = Object.fromEntries(LEAD_STAGES.map((k) => [k, 0])) as Record<LeadStage, number>;
  let stageTasks = 0;
  for (const t of merged) {
    const parts = stages(logOf.get(t.id) ?? [], t.labeledAt ?? t.createdAt, t.prMergedAt);
    if (!parts) continue;
    stageTasks++;
    for (const k of LEAD_STAGES) stageTotals[k] += parts[k];
  }

  const waits: number[] = [];
  let waitingNow = 0;
  let longestWaitMs: number | null = null;
  const totals = zeroCounts();
  let tasksWithRework = 0;
  let tasksWithSpecRuns = 0;

  for (const t of input.tasks) {
    const log = logOf.get(t.id) ?? [];
    const counts = zeroCounts();
    let specRuns = 0;
    log.forEach((row, i) => {
      const prev = log[i - 1];
      const next = log[i + 1];
      if (row.state === 'spec_review') {
        if (next) {
          if (inPeriod(next.at)) waits.push(ms(row.at, next.at));
        } else if (t.state === 'spec_review') {
          waitingNow++;
          longestWaitMs = Math.max(longestWaitMs ?? 0, ms(row.at, now));
        }
      }
      if (row.state === 'spec_running' && inPeriod(row.at)) {
        specRuns++;
        const cause = prev ? reworkCause(prev, row) : null;
        if (cause) counts[cause]++;
      }
    });
    if (specRuns > 0) tasksWithSpecRuns++;
    const total = REWORK_CAUSES.reduce((n, c) => n + counts[c], 0);
    if (total > 0) {
      tasksWithRework++;
      for (const c of REWORK_CAUSES) totals[c] += counts[c];
    }
  }
  const costs = timeStats(merged.map((t) => t.costUsd));

  return {
    repo: input.repo,
    from: from.toISOString(),
    to: to.toISOString(),
    stateLogSince: input.logSince?.toISOString() ?? null,
    leadTime: {
      stats: timeStats(leadRows.map((r) => r.leadMs)),
      toPr: timeStats(leadRows.flatMap((r) => (r.toPrMs === null ? [] : [r.toPrMs]))),
      prWait: timeStats(leadRows.flatMap((r) => (r.prWaitMs === null ? [] : [r.prWaitMs]))),
      closedUnmerged,
      openPrs: input.openPrs,
      slowest: leadRows.slice(0, SLOWEST),
      trend: trend(leadRows, from, to),
      stages: { tasks: stageTasks, totalMs: stageTotals },
    },
    automation: automation(merged),
    specReview: { stats: timeStats(waits), waitingNow, longestWaitMs },
    rework: { totals, tasksWithSpecRuns, tasksWithRework },
    cost: {
      spendUsd: input.spendUsd,
      perMergedPr: {
        medianUsd: costs.medianMs,
        maxUsd: costs.maxMs,
        totalUsd: merged.reduce((n, t) => n + t.costUsd, 0),
      },
    },
    reworkPerTask: reworkPerTask(merged, logOf, input.codeRuns ?? [], input.prRounds ?? []),
  };
}

function stages(log: StateLogRow[], labeled: Date, mergedAt: Date): Record<LeadStage, number> | null {
  if (log[0]?.state !== 'queued') return null;
  const parts = Object.fromEntries(LEAD_STAGES.map((k) => [k, 0])) as Record<LeadStage, number>;
  parts.queue += ms(labeled, new Date(Math.min(log[0].at.getTime(), mergedAt.getTime())));
  log.forEach((row, i) => {
    const start = Math.max(row.at.getTime(), labeled.getTime());
    const end = Math.min(log[i + 1]?.at.getTime() ?? mergedAt.getTime(), mergedAt.getTime());
    if (end > start) parts[STAGE_OF[row.state]] += end - start;
  });
  return parts;
}

function trend(rows: LeadTimeRow[], from: Date, to: Date): FlowReportDto['leadTime']['trend'] {
  const span = to.getTime() - from.getTime();
  let bucketDays = 30;
  if (span <= 14 * DAY) bucketDays = 1;
  else if (span <= 183 * DAY) bucketDays = 7;
  const size = bucketDays * DAY;
  const count = Math.max(1, Math.ceil(span / size));
  const buckets: LeadTimeRow[][] = Array.from({ length: count }, () => []);
  for (const r of rows) {
    const i = Math.min(count - 1, Math.floor((Date.parse(r.mergedAt) - from.getTime()) / size));
    buckets[i]?.push(r);
  }
  const median = (v: (number | null)[]) => timeStats(v.filter((x): x is number => x !== null)).medianMs;
  const points: LeadTrendPoint[] = buckets.map((b, i) => ({
    start: new Date(from.getTime() + i * size).toISOString(),
    count: b.length,
    leadMs: median(b.map((r) => r.leadMs)),
    toPrMs: median(b.map((r) => r.toPrMs)),
    prWaitMs: median(b.map((r) => r.prWaitMs)),
  }));
  return { bucketDays, points };
}

function automation(rows: FactTask[]): FlowReportDto['automation'] {
  const specApprovals: FlowReportDto['automation']['specApprovals'] = {
    person: 0,
    auto: 0,
    no_questions: 0,
    timeout: 0,
    unknown: 0,
  };
  for (const r of rows) specApprovals[r.specApprovedBy ?? 'unknown']++;
  const rounds = timeStats(rows.map((r) => r.prRound));
  return {
    specApprovals,
    prRounds: {
      median: rounds.medianMs,
      max: rounds.maxMs,
      tasksWithRounds: rows.filter((r) => r.prRound > 0).length,
    },
  };
}

function reworkPerTask(
  merged: FactTask[],
  logOf: Map<number, StateLogRow[]>,
  codeRuns: CodeRunFact[],
  prRounds: PrRoundFact[],
): FlowReportDto['reworkPerTask'] {
  const runsOf = new Map<number, CodeRunFact[]>();
  for (const r of codeRuns) runsOf.set(r.taskId, [...(runsOf.get(r.taskId) ?? []), r]);
  const iterations: number[] = [];
  const returns: number[] = [];
  const rounds: number[] = [];
  const byCause = Object.fromEntries(FIX_ROUND_CAUSES.map((c) => [c, 0])) as Record<FixRoundCause, number>;
  let tasksWithLog = 0;
  let noRework = 0;
  for (const t of merged) {
    const log = logOf.get(t.id) ?? [];
    const fix = fixRounds(runsOf.get(t.id) ?? []);
    rounds.push(fix.length);
    for (const c of fix) byCause[c]++;
    if (log[0]?.state !== 'queued') continue;
    tasksWithLog++;
    const it = specIterations(log);
    const ret = specReturns(log);
    if (it > 0) iterations.push(it);
    returns.push(ret);
    if (it <= 1 && ret === 0 && fix.length === 0 && t.prRound === 0) noRework++;
  }
  const byKind = Object.fromEntries(PR_ROUND_KINDS.map((k) => [k, 0])) as Record<PrRoundKind, number>;
  for (const p of prRounds) byKind[prRoundKind(p)]++;
  return {
    base: merged.length,
    tasksWithLog,
    specIterations: {
      ...countStats(iterations),
      firstRun: iterations.filter((n) => n === 1).length,
    },
    specReturns: {
      ...countStats(returns),
      tasksWithReturns: returns.filter((n) => n > 0).length,
    },
    fixRounds: {
      ...countStats(rounds),
      tasksWithRounds: rounds.filter((n) => n > 0).length,
      byCause,
    },
    prRounds: {
      ...countStats(merged.map((t) => t.prRound)),
      tasksWithRounds: merged.filter((t) => t.prRound > 0).length,
      byKind,
    },
    noRework,
  };
}

function specIterations(log: StateLogRow[]): number {
  let count = 0;
  for (const [i, row] of log.entries()) {
    if (row.state === 'coding' || row.state === 'reviewing' || row.state === 'stories_running') break;
    if (row.state !== 'spec_running') continue;
    const prev = log[i - 1];
    const cause = prev ? reworkCause(prev, row) : null;
    if (count === 0 || cause === 'request_changes' || cause === 'retry_failed') count++;
  }
  return count;
}

function specReturns(log: StateLogRow[]): number {
  return log.filter((row, i) => {
    const prev = log[i - 1]?.state;
    return row.state === 'needs_spec_change' && (prev === 'coding' || prev === 'reviewing');
  }).length;
}

function fixRounds(runs: CodeRunFact[]): FixRoundCause[] {
  const last = new Map<string, CodeRunFact>();
  for (const r of runs) last.set(`${r.prRound}:${r.round}`, r);
  const causes: FixRoundCause[] = [];
  for (const r of last.values()) {
    if (r.round < 1) continue;
    const before = last.get(`${r.prRound}:${r.round - 1}`);
    causes.push(!before || before.checkBlocking ? 'check' : 'review_qa');
  }
  return causes;
}

function prRoundKind(p: PrRoundFact): PrRoundKind {
  if (p.route === null) return 'none';
  if (p.route !== 'reply') return p.route;
  if (p.syncResult === 'conflict') return 'conflict';
  if (p.syncResult === 'merged' && p.syncCheckPassed === false) return 'fix_check';
  return 'reply';
}

function countStats(values: number[]): CountStats {
  const s = timeStats(values);
  const mean = values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  return { tasks: s.count, mean, median: s.medianMs, max: s.maxMs };
}

function reworkCause(prev: StateLogRow, row: StateLogRow): ReworkCause | null {
  if (prev.state === 'spec_review') return 'request_changes';
  if (prev.state === 'needs_spec_change') return 'spec_change';
  if (prev.step === 'triage') return 'pr_review';
  if (prev.state === 'failed' && prev.step === row.step) return 'retry_failed';
  return null;
}

export function timeStats(values: number[]): TimeStats {
  if (values.length === 0) return { count: 0, medianMs: null, maxMs: null };
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  const median = v.length % 2 ? (v[mid] ?? 0) : ((v[mid - 1] ?? 0) + (v[mid] ?? 0)) / 2;
  return { count: v.length, medianMs: median, maxMs: v.at(-1) ?? 0 };
}

function groupLog(log: StateLogRow[]): Map<number, StateLogRow[]> {
  const map = new Map<number, StateLogRow[]>();
  for (const r of log) {
    const list = map.get(r.taskId) ?? [];
    list.push(r);
    map.set(r.taskId, list);
  }
  return map;
}

function zeroCounts(): Record<ReworkCause, number> {
  return Object.fromEntries(REWORK_CAUSES.map((c) => [c, 0])) as Record<ReworkCause, number>;
}

const ms = (a: Date, b: Date) => Math.max(0, b.getTime() - a.getTime());
