import { NEEDS_PERSON_STATES, TASK_STATE_INFO, storyWait, type EpicStory, type TaskState } from '@ai-factory/shared';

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
