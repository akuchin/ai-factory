import {
  NEEDS_PERSON_STATES,
  TASK_STATE_INFO,
  type RunDto,
  type StateLogEntryDto,
  type StepRole,
  type TaskState,
} from '@ai-factory/shared';

export type SpanKind = 'work' | 'person' | 'queued' | 'stories' | 'failed';

export interface Span {
  kind: SpanKind;
  title: string;
  from: number;
  to: number;
}

export interface TimelineRow {
  key: string;
  spans: Span[];
  end: { state: TaskState; at: number } | null;
}

function stateKind(state: TaskState): SpanKind {
  if (state === 'pr_ready' || NEEDS_PERSON_STATES.includes(state)) return 'person';
  if (state === 'queued') return 'queued';
  if (state === 'stories_running') return 'stories';
  return 'work';
}

export function stateRow(key: string, history: StateLogEntryDto[], now: number): TimelineRow {
  const first = history.findIndex((e) => e.state !== 'queued');
  const entries = first < 0 ? [] : history.slice(first);
  const spans: Span[] = [];
  let end: TimelineRow['end'] = null;
  entries.forEach((e, i) => {
    const at = Date.parse(e.at);
    if (TASK_STATE_INFO[e.state].final) {
      end = { state: e.state, at };
      return;
    }
    const next = entries[i + 1];
    spans.push({
      kind: stateKind(e.state),
      title: TASK_STATE_INFO[e.state].title,
      from: at,
      to: next ? Date.parse(next.at) : now,
    });
  });
  return { key, spans, end };
}

export const hasPersonWait = (history: StateLogEntryDto[]) => history.some((e) => stateKind(e.state) === 'person');

const ROLE_ORDER: StepRole[] = ['plan', 'spec', 'code', 'review', 'qa', 'triage'];
const FAILED_RUNS: readonly RunDto['state'][] = ['failed', 'interrupted', 'cancelled'];

type RunView = Pick<RunDto, 'role' | 'step' | 'round' | 'state' | 'startedAt' | 'finishedAt'>;

export function runRows(runs: RunView[], now: number): TimelineRow[] {
  return ROLE_ORDER.flatMap((role) => {
    const spans = runs
      .filter((r) => r.role === role)
      .map(
        (r): Span => ({
          kind: FAILED_RUNS.includes(r.state) ? 'failed' : 'work',
          title: `${r.step} · round ${r.round} · ${r.state}`,
          from: Date.parse(r.startedAt),
          to: r.finishedAt ? Date.parse(r.finishedAt) : now,
        }),
      )
      .sort((a, b) => a.from - b.from);
    return spans.length ? [{ key: role, spans, end: null }] : [];
  });
}

export const rowStart = (r: TimelineRow) => r.spans[0]?.from ?? r.end?.at ?? null;
export const rowFinish = (r: TimelineRow) => r.end?.at ?? r.spans.at(-1)?.to ?? null;

export function activeMs(r: TimelineRow): number | null {
  const start = rowStart(r);
  const finish = rowFinish(r);
  return start === null || finish === null ? null : finish - start;
}

export function rowTotals(r: TimelineRow) {
  const sum = (kind: SpanKind) => r.spans.filter((s) => s.kind === kind).reduce((n, s) => n + s.to - s.from, 0);
  return { wallMs: activeMs(r) ?? 0, personMs: sum('person') };
}

export interface TimeBreak {
  from: number;
  to: number;
}

export interface TimeScale {
  start: number;
  end: number;
  breaks: TimeBreak[];
  x: (t: number) => number;
}

const MINUTE = 60_000;
const BUSY: readonly SpanKind[] = ['work', 'queued', 'failed'];

export function timeScale(rows: TimelineRow[], o: { minBreakMs: number; breakShare: number }): TimeScale | null {
  const starts = rows.map(rowStart).filter((t): t is number => t !== null);
  const finishes = rows.map(rowFinish).filter((t): t is number => t !== null);
  if (!starts.length) return null;
  const start = Math.min(...starts);
  const end = Math.max(...finishes, start + MINUTE);
  const busy = rows
    .flatMap((r) => [
      ...r.spans.filter((s) => BUSY.includes(s.kind)).map((s) => [s.from, s.to] as const),
      ...(r.end ? [[r.end.at, r.end.at] as const] : []),
    ])
    .sort((a, b) => a[0] - b[0]);
  const breaks: TimeBreak[] = [];
  const pad = 5 * MINUTE;
  let cursor = start;
  for (const [from, to] of [...busy, [end, end] as const]) {
    if (from - cursor >= o.minBreakMs) breaks.push({ from: cursor + pad, to: from - pad });
    cursor = Math.max(cursor, to);
  }
  const hidden = breaks.reduce((n, b) => n + b.to - b.from, 0);
  const visible = end - start - hidden;
  const breakUnits = visible * o.breakShare;
  const total = visible + breakUnits * breaks.length;
  const x = (t: number) => {
    let units = t - start;
    for (const b of breaks) {
      if (t <= b.from) break;
      units -= Math.min(t, b.to) - b.from;
      units += t >= b.to ? breakUnits : (breakUnits * (t - b.from)) / (b.to - b.from);
    }
    return Math.min(1, Math.max(0, units / total));
  };
  return { start, end, breaks, x };
}

const TICK_STEPS = [5, 10, 15, 30, 60, 120, 180, 360, 720, 1440].map((m) => m * MINUTE);

export function timeTicks(scale: TimeScale, maxTicks: number): number[] {
  const hidden = scale.breaks.reduce((n, b) => n + b.to - b.from, 0);
  const visible = scale.end - scale.start - hidden;
  const step = TICK_STEPS.find((s) => visible / s <= maxTicks) ?? (TICK_STEPS.at(-1) as number);
  const offset = new Date(scale.start).getTimezoneOffset() * MINUTE;
  const ticks: number[] = [];
  for (let t = Math.ceil((scale.start - offset) / step) * step + offset; t <= scale.end; t += step) {
    if (!scale.breaks.some((b) => t > b.from - 10 * MINUTE && t < b.to + 10 * MINUTE)) ticks.push(t);
  }
  return ticks;
}
