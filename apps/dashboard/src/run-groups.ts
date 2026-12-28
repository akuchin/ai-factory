import type { RunDto } from '@ai-factory/shared';

export interface RunStack {
  kind: 'stack';
  key: string;
  step: string;
  runs: RunDto[];
  costUsd: number;
  error: string | null;
}

export type RunItem = { kind: 'run'; run: RunDto } | RunStack;

export interface RunGroup {
  key: string;
  label: string;
  items: RunItem[];
}

const isLive = (r: RunDto) => r.state === 'running' || r.state === 'detached';

const collapses = (r: RunDto) => (r.state === 'failed' || r.state === 'interrupted') && !r.neededRepos;

function stackOf(runs: RunDto[]): RunStack {
  const oldest = runs[runs.length - 1] as RunDto;
  return {
    kind: 'stack',
    key: oldest.id,
    step: oldest.step,
    runs,
    costUsd: runs.reduce((sum, r) => sum + r.usage.costUsd, 0),
    error: runs.find((r) => r.error)?.error ?? null,
  };
}

function roundItems(newestFirst: RunDto[]): RunItem[] {
  const rows: { run: RunDto; older: RunDto[] }[] = [];
  const lastRowOfStep = new Map<string, (typeof rows)[number]>();
  for (const run of newestFirst) {
    const newer = lastRowOfStep.get(run.step);
    if (newer && collapses(run)) {
      newer.older.push(run);
      continue;
    }
    const row = { run, older: [] };
    rows.push(row);
    lastRowOfStep.set(run.step, row);
  }
  return rows.flatMap(({ run, older }): RunItem[] => [{ kind: 'run', run }, ...(older.length ? [stackOf(older)] : [])]);
}

export function runGroups(runs: RunDto[]): RunGroup[] {
  const newestFirst = [...runs].reverse();
  const rounds = new Map<string, RunDto[]>();
  for (const r of newestFirst.filter((x) => !isLive(x))) {
    const key = `${r.prRound}:${r.round}`;
    rounds.set(key, [...(rounds.get(key) ?? []), r]);
  }
  const out = [...rounds].map(([key, list]): RunGroup => {
    const { prRound, round } = list[0] as RunDto;
    return { key, label: `${prRound ? `PR round ${prRound} · ` : ''}round ${round}`, items: roundItems(list) };
  });
  const running = newestFirst.filter(isLive);
  if (!running.length) return out;
  return [{ key: 'running', label: 'running now', items: running.map((run) => ({ kind: 'run', run })) }, ...out];
}

export function stackText(runs: RunDto[]): string {
  const counts = (['failed', 'interrupted'] as const)
    .map((state) => ({ state, n: runs.filter((r) => r.state === state).length }))
    .filter((c) => c.n > 0)
    .map((c) => `${c.n} ${c.state}`);
  return `${counts.join(', ')} ${runs.length === 1 ? 'attempt' : 'attempts'}`;
}
