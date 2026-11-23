import {
  NEEDS_PERSON_STATES,
  TASK_STATE_INFO,
  storyWait,
  type EpicStory,
  type StateLogEntryDto,
  type TaskState,
} from '@ai-factory/shared';

type GraphStory = Pick<EpicStory, 'key' | 'dependsOn'>;

export function storySteps<T extends GraphStory>(stories: T[]): T[][] {
  const byKey = new Map(stories.map((s) => [s.key, s]));
  const step = new Map<string, number>();
  const stepOf = (s: T, seen: Set<string>): number => {
    const known = step.get(s.key);
    if (known !== undefined) return known;
    if (seen.has(s.key)) return 0;
    seen.add(s.key);
    const deps = s.dependsOn.map((d) => byKey.get(d)).filter((d): d is T => !!d);
    const n = deps.length ? 1 + Math.max(...deps.map((d) => stepOf(d, seen))) : 0;
    step.set(s.key, n);
    return n;
  };
  const columns: T[][] = [];
  for (const s of stories) {
    const n = stepOf(s, new Set());
    columns[n] = [...(columns[n] ?? []), s];
  }
  return columns.filter(Boolean);
}

export function storyChain(key: string, stories: GraphStory[]): Set<string> {
  const chain = new Set([key]);
  const walk = (next: (k: string) => string[]) => {
    const todo = [key];
    while (todo.length) {
      for (const k of next(todo.pop() as string)) {
        if (chain.has(k)) continue;
        chain.add(k);
        todo.push(k);
      }
    }
  };
  walk((k) => stories.find((s) => s.key === k)?.dependsOn ?? []);
  walk((k) => stories.filter((s) => s.dependsOn.includes(k)).map((s) => s.key));
  return chain;
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: 'done' | 'open' | 'area';
  areas?: string[];
}

type EdgeStory = EpicStory & { state: TaskState | null; skipped: boolean };

export function graphEdges(stories: EdgeStory[]): GraphEdge[] {
  const done = (k: string) => {
    const s = stories.find((x) => x.key === k);
    return !!s && (s.skipped || s.state === 'merged');
  };
  const edges: GraphEdge[] = stories.flatMap((s) =>
    s.dependsOn.map((d): GraphEdge => ({ from: d, to: s.key, kind: done(d) ? 'done' : 'open' })),
  );
  for (const s of stories) {
    const wait = storyWait(s, stories);
    if (wait?.kind !== 'areas') continue;
    for (const b of wait.by) edges.push({ from: b.key, to: s.key, kind: 'area', areas: b.areas });
  }
  return edges;
}

export type CardTone = 'done' | 'skipped' | 'live' | 'person' | 'ended' | 'idle';

export function cardTone(s: { state: TaskState | null; skipped: boolean }): CardTone {
  if (s.skipped) return 'skipped';
  if (!s.state) return 'idle';
  if (s.state === 'merged') return 'done';
  if (NEEDS_PERSON_STATES.includes(s.state)) return 'person';
  if (TASK_STATE_INFO[s.state].final) return 'ended';
  return 'live';
}

export type SpanKind = 'work' | 'person' | 'queued' | 'stories';

export interface Span {
  kind: SpanKind;
  state: TaskState;
  from: number;
  to: number;
}

export interface TimelineRow {
  key: string;
  spans: Span[];
  end: { state: TaskState; at: number } | null;
}

function spanKind(state: TaskState, epic: boolean): SpanKind {
  if (NEEDS_PERSON_STATES.includes(state)) return 'person';
  if (state === 'queued') return 'queued';
  if (state === 'stories_running') return 'stories';
  if (state === 'pr_ready' && epic) return 'person';
  return 'work';
}

export function timelineRow(key: string, history: StateLogEntryDto[], epic: boolean, now: number): TimelineRow {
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
    spans.push({ kind: spanKind(e.state, epic), state: e.state, from: at, to: next ? Date.parse(next.at) : now });
  });
  return { key, spans, end };
}

export const rowStart = (r: TimelineRow) => r.spans[0]?.from ?? r.end?.at ?? null;
export const rowFinish = (r: TimelineRow) => r.end?.at ?? r.spans.at(-1)?.to ?? null;

export function activeMs(r: TimelineRow): number | null {
  const start = rowStart(r);
  const finish = rowFinish(r);
  return start === null || finish === null ? null : finish - start;
}

export function epicTotals(r: TimelineRow) {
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

export function timeScale(rows: TimelineRow[], o: { minBreakMs: number; breakShare: number }): TimeScale | null {
  const starts = rows.map(rowStart).filter((t): t is number => t !== null);
  const finishes = rows.map(rowFinish).filter((t): t is number => t !== null);
  if (!starts.length) return null;
  const start = Math.min(...starts);
  const end = Math.max(...finishes, start + MINUTE);
  const busy = rows
    .flatMap((r) => [
      ...r.spans.filter((s) => s.kind === 'work' || s.kind === 'queued').map((s) => [s.from, s.to] as const),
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

const TICK_STEPS = [15, 30, 60, 120, 180, 360, 720, 1440].map((m) => m * MINUTE);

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
