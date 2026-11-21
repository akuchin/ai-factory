import {
  NEEDS_PERSON_STATES,
  shortAreas,
  storyWait,
  type EpicDto,
  type EpicStory,
  type EpicStoryDto,
  type TaskDto,
  type TaskState,
} from '@ai-factory/shared';

/** The body of POST /api/tasks/:id/epic/action. The factory has no shared type for it. */
export type EpicAction = 'skip' | 'restart' | 'retry_sync' | 'resolve_sync' | 'replan';

const ENDED_NO_MERGE: readonly TaskState[] = ['cancelled', 'pr_closed'];

/** The epic waits for "Restart" or "Skip" of these stories. A failed or stopped story has "Retry" on its own page. */
export const endedWithoutMerge = (s: EpicStoryDto) =>
  !s.skipped && s.state !== null && ENDED_NO_MERGE.includes(s.state);

type WaitView = Pick<EpicStoryDto, keyof EpicStory | 'state' | 'skipped'>;

/** No text for a wait on dependencies: the "Depends on" column marks the open ones. */
export function waitText(story: WaitView, stories: WaitView[]): string | null {
  const wait = storyWait(story, stories);
  if (!wait || wait.kind === 'deps') return null;
  if (wait.kind === 'areas') return `area busy: ${wait.by.map((b) => `${shortAreas(b.areas)} (${b.key})`).join('; ')}`;
  return `story limit: ${wait.running} running`;
}

export function depDone(key: string, stories: WaitView[]): boolean {
  const dep = stories.find((s) => s.key === key);
  return !!dep && (dep.skipped || dep.state === 'merged');
}

export function epicProgress(epic: EpicDto) {
  const all = [...epic.stories, ...epic.fixStories];
  return {
    merged: epic.stories.filter((s) => !s.skipped && s.state === 'merged').length,
    skipped: epic.stories.filter((s) => s.skipped).length,
    total: epic.stories.length,
    costUsd: all.reduce((sum, s) => sum + s.costUsd, 0),
  };
}

/** The workflow joins the reasons with a new line and keeps the first blocked key in `step`. */
export const syncBlocked = (t: Pick<TaskDto, 'step' | 'error'>) =>
  t.step === 'sync' || (t.error ?? '').split('\n').some((line) => line.startsWith('The sync'));

export function epicMark(t: Pick<TaskDto, 'kind' | 'issueNumber' | 'storyKey'>): string | null {
  if (t.kind === 'epic') return 'epic';
  if (t.kind === 'story') return `epic #${t.issueNumber} · ${t.storyKey}`;
  return null;
}

export const storyLabel = (t: Pick<TaskDto, 'storyKey'>) => t.storyKey;

export function epicChip(s: { merged: number; total: number; needYou: number }) {
  return {
    text: `epic · ${s.merged}/${s.total} merged`,
    needYou: s.needYou > 0 ? `${s.needYou} need you` : null,
  };
}

/** A row of a board table: a usual task, or an epic with the stories that the table shows. */
export type BoardRow =
  | { kind: 'task'; task: TaskDto }
  | { kind: 'epic'; epic: TaskDto; stories: TaskDto[]; all: TaskDto[] };

/**
 * Puts each story under its epic. An epic shows when it matches or when one of its stories matches.
 * A story with an unknown epic is a top row, so no task disappears. The stories sort by task ID (the plan order).
 */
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

/** The most urgent group (lowest rank) of the epic and its shown stories. */
export const rowGroup = (row: BoardRow, rank: (t: TaskDto) => number) => Math.min(...rowTasks(row).map(rank));

/** The most recent update time (ms) of the epic and its shown stories. */
export const rowUpdated = (row: BoardRow) => Math.max(...rowTasks(row).map((t) => Date.parse(t.updatedAt)));

export const needsPerson = (t: Pick<TaskDto, 'state'>) => NEEDS_PERSON_STATES.includes(t.state);

/** The progress of an epic, from all its story tasks. */
export function epicSummary(all: TaskDto[]) {
  return {
    merged: all.filter((t) => t.state === 'merged').length,
    total: all.length,
    needYou: all.filter(needsPerson).length,
  };
}

export const epicOpenKey = (epicId: number) => `board.epic.${epicId}`;

/**
 * The open state of an epic on page load. A story that needs a person opens the epic.
 * Then the stored choice. Then the default: closed for a finished epic.
 */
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
  } catch {
    /* The default applies. */
  }
  return epic.state !== 'merged' && epic.state !== 'cancelled';
}
