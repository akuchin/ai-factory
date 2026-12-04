import {
  type EpicAction,
  issueLabel,
  NEEDS_PERSON_STATES,
  shortAreas,
  storyWait,
  type EpicDto,
  type EpicStory,
  type EpicStoryDto,
  type TaskDto,
  type TaskState,
} from '@ai-factory/shared';

export type { EpicAction };

const ENDED_NO_MERGE: readonly TaskState[] = ['cancelled', 'pr_closed'];

export const endedWithoutMerge = (s: EpicStoryDto) =>
  !s.skipped && s.state !== null && ENDED_NO_MERGE.includes(s.state);

type WaitView = Pick<EpicStoryDto, keyof EpicStory | 'state' | 'skipped'>;

export function waitText(story: WaitView, stories: WaitView[]): string | null {
  const wait = storyWait(story, stories);
  if (!wait || wait.kind === 'deps') return null;
  if (wait.kind === 'areas') return `area busy: ${wait.by.map((b) => `${shortAreas(b.areas)} (${b.key})`).join('; ')}`;
  return `story limit: ${wait.running} running`;
}

const isDone = (skipped: boolean | undefined, state: string | null) => !!skipped || state === 'merged';

export function depDone(key: string, stories: WaitView[]): boolean {
  const dep = stories.find((s) => s.key === key);
  return !!dep && isDone(dep.skipped, dep.state);
}

export function epicProgress(epic: EpicDto) {
  return {
    done: epic.stories.filter((s) => isDone(s.skipped, s.state)).length,
    skipped: epic.stories.filter((s) => s.skipped).length,
    total: epic.stories.length,
  };
}

export function epicCost(t: Pick<TaskDto, 'costUsd' | 'totalCostUsd'>) {
  return { epicRunsUsd: t.costUsd, storiesUsd: t.totalCostUsd - t.costUsd, totalUsd: t.totalCostUsd };
}

export const syncBlocked = (t: Pick<TaskDto, 'step' | 'error'>) =>
  t.step === 'sync' || (t.error ?? '').split('\n').some((line) => line.startsWith('The sync'));

export function epicMark(t: Pick<TaskDto, 'kind' | 'repo' | 'tracker' | 'issueKey' | 'storyKey'>): string | null {
  if (t.kind === 'epic') return 'epic';
  if (t.kind === 'story') return `epic ${issueLabel(t, false)} · ${t.storyKey}`;
  return null;
}

export const storyLabel = (t: Pick<TaskDto, 'storyKey'>) => t.storyKey;

export function epicChip(s: { done: number; total: number; needYou: number }) {
  return {
    text: `epic · ${s.done}/${s.total} done`,
    needYou: s.needYou > 0 ? `${s.needYou} need you` : null,
  };
}

export type BoardRow =
  | { kind: 'task'; task: TaskDto }
  | { kind: 'epic'; epic: TaskDto; stories: TaskDto[]; all: TaskDto[] };

export function groupRows(
  tasks: TaskDto[],
  match: (t: TaskDto) => boolean,
  order: (a: BoardRow, b: BoardRow) => number,
): BoardRow[] {
  const epicIds = new Set(tasks.filter((t) => t.kind === 'epic').map((t) => t.id));
  const byEpic = new Map<number, TaskDto[]>();
  for (const t of tasks) {
    if (t.kind !== 'story' || t.epicId === null || !epicIds.has(t.epicId)) continue;
    byEpic.set(t.epicId, [...(byEpic.get(t.epicId) ?? []), t]);
  }
  const rows: BoardRow[] = [];
  for (const t of tasks) {
    if (t.kind === 'epic') {
      const all = (byEpic.get(t.id) ?? []).sort((a, b) => a.id - b.id);
      const stories = all.filter(match);
      if (match(t) || stories.length > 0) rows.push({ kind: 'epic', epic: t, stories, all });
    } else if (match(t) && !(t.kind === 'story' && t.epicId !== null && epicIds.has(t.epicId))) {
      rows.push({ kind: 'task', task: t });
    }
  }
  return rows.sort(order);
}

const rowTasks = (row: BoardRow) => (row.kind === 'task' ? [row.task] : [row.epic, ...row.stories]);

export const rowGroup = (row: BoardRow, rank: (t: TaskDto) => number) => Math.min(...rowTasks(row).map(rank));

export const rowUpdated = (row: BoardRow) => Math.max(...rowTasks(row).map((t) => Date.parse(t.updatedAt)));

const needsPerson = (t: Pick<TaskDto, 'state'>) => NEEDS_PERSON_STATES.includes(t.state);

export function epicSummary(all: TaskDto[]) {
  return {
    done: all.filter((t) => isDone(t.storyPlan?.skipped, t.state)).length,
    total: all.length,
    needYou: all.filter(needsPerson).length,
  };
}

export const epicOpenKey = (epicId: number) => `board.epic.${epicId}`;

export function initialOpen(
  epic: Pick<TaskDto, 'id' | 'state'>,
  all: Pick<TaskDto, 'state'>[],
  storage: Pick<Storage, 'getItem'> | null,
): boolean {
  if (all.some(needsPerson)) return true;
  try {
    const stored = storage?.getItem(epicOpenKey(epic.id));
    if (stored === 'open') return true;
    if (stored === 'closed') return false;
  } catch {}
  return epic.state !== 'merged' && epic.state !== 'cancelled';
}
