import {
  REWORK_CAUSES,
  type FlowReportDto,
  type LeadTimeRow,
  type ReportTaskRef,
  type ReworkCause,
  type ReworkRow,
  type TimeStats,
} from '@ai-factory/shared';
import type { FactTask, StateLogRow } from '../db/store';

export interface FlowInput {
  repo: string | null;
  from: Date;
  to: Date;
  now: Date;
  tasks: FactTask[];
  /** The state log of the tasks, in the order of the rows. */
  log: StateLogRow[];
  logSince: Date | null;
  openPrs: number;
}

/**
 * Builds the flow report from the tasks and the state log. The rules:
 *
 * - Lead time: from the label to the merge of the PR. Only the PRs that merged in the period.
 *   A PR that closed with no merge is a separate list.
 * - Spec review wait: the time in the state spec_review. Only the waits that ended in the period.
 * - Spec rework: each start of a spec run in the period, with the cause from the state before it:
 *   spec_review ("Request changes"), needs_spec_change ("Change the spec"), or failed in the spec step ("Retry").
 */
export function buildFlowReport(input: FlowInput): FlowReportDto {
  const { from, to, now } = input;
  const inPeriod = (d: Date | null): d is Date => d !== null && d >= from && d <= to;
  const logOf = groupLog(input.log);
  const ref = (t: FactTask): ReportTaskRef => ({
    taskId: t.id,
    repo: t.repo,
    issueNumber: t.issueNumber,
    title: t.title,
  });

  // Lead time
  const leadRows: LeadTimeRow[] = [];
  for (const t of input.tasks) {
    if (!inPeriod(t.prMergedAt)) continue;
    const labeled = t.labeledAt ?? t.createdAt;
    const prReady = logOf.get(t.id)?.find((r) => r.state === 'pr_ready')?.at ?? null;
    leadRows.push({
      ...ref(t),
      prNumber: t.prNumber,
      prUrl: t.prUrl,
      labeledAt: labeled.toISOString(),
      prReadyAt: prReady?.toISOString() ?? null,
      mergedAt: t.prMergedAt.toISOString(),
      leadMs: ms(labeled, t.prMergedAt),
      toPrMs: prReady ? ms(labeled, prReady) : null,
      prWaitMs: prReady ? ms(prReady, t.prMergedAt) : null,
    });
  }
  leadRows.sort((a, b) => b.leadMs - a.leadMs);
  const closedUnmerged = input.tasks
    .filter((t) => !t.prMergedAt && inPeriod(t.prClosedAt))
    .map((t) => ({ ...ref(t), prNumber: t.prNumber, prUrl: t.prUrl, closedAt: t.prClosedAt!.toISOString() }))
    .sort((a, b) => b.closedAt.localeCompare(a.closedAt));

  // Spec review wait and spec rework
  const waits: number[] = [];
  const waitingNow: FlowReportDto['specReview']['waitingNow'] = [];
  const totals = zeroCounts();
  const reworkRows: ReworkRow[] = [];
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
          waitingNow.push({ ...ref(t), since: row.at.toISOString(), waitMs: ms(row.at, now) });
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
      reworkRows.push({ ...ref(t), counts, total });
      for (const c of REWORK_CAUSES) totals[c] += counts[c];
    }
  }
  reworkRows.sort((a, b) => b.total - a.total || a.taskId - b.taskId);
  waitingNow.sort((a, b) => b.waitMs - a.waitMs);

  return {
    repo: input.repo,
    from: from.toISOString(),
    to: to.toISOString(),
    stateLogSince: input.logSince?.toISOString() ?? null,
    leadTime: {
      stats: timeStats(leadRows.map((r) => r.leadMs)),
      toPr: timeStats(leadRows.flatMap((r) => (r.toPrMs === null ? [] : [r.toPrMs]))),
      prWait: timeStats(leadRows.flatMap((r) => (r.prWaitMs === null ? [] : [r.prWaitMs]))),
      rows: leadRows,
      closedUnmerged,
      openPrs: input.openPrs,
    },
    specReview: { stats: timeStats(waits), waitingNow },
    rework: { totals, tasksWithSpecRuns, rows: reworkRows },
  };
}

/** The cause of a new spec run, from the state before it. null: the first run or a retry after "Stop". */
function reworkCause(prev: StateLogRow, row: StateLogRow): ReworkCause | null {
  if (prev.state === 'spec_review') return 'request_changes';
  if (prev.state === 'needs_spec_change') return 'spec_change';
  if (prev.state === 'failed' && prev.step === row.step) return 'retry_failed';
  return null;
}

/** The median and the maximum. The median of an even count is the mean of the two middle values. */
export function timeStats(values: number[]): TimeStats {
  if (values.length === 0) return { count: 0, medianMs: null, maxMs: null };
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  const median = v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
  return { count: v.length, medianMs: median, maxMs: v[v.length - 1]! };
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
