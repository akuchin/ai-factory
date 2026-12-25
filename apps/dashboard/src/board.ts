import { DONE_STATES, type FinishedTasksDto, matchesText, NEEDS_PERSON_STATES, type TaskDto } from '@ai-factory/shared';
import { type BoardRow, groupRows, rowGroup, rowUpdated } from './epic';

export const BOARD_PAGE_SIZE = 25;

export function pageWindow(page: number, size: number, liveRows: number) {
  const start = (page - 1) * size;
  const end = start + size;
  return {
    live: { start: Math.min(start, liveRows), end: Math.min(end, liveRows) },
    finished: { offset: Math.max(0, start - liveRows), limit: Math.max(0, end - Math.max(start, liveRows)) },
  };
}

export const pageCount = (rows: number, size: number) => Math.max(1, Math.ceil(rows / size));

export interface FinishedQuery {
  group: 'all' | 'done' | 'cancelled';
  repo: string | null;
  q: string;
  offset: number;
  limit: number;
}

export function boardLoader<L, F>(deps: {
  liveTasks: () => Promise<L>;
  finishedTasks: (q: FinishedQuery) => Promise<F>;
  query: () => FinishedQuery;
  setLive: (live: L) => void;
  setFinished: (finished: F) => void;
}) {
  let lastKey = '';
  let liveLoaded = false;
  let request = 0;
  async function requestFinished() {
    const mine = ++request;
    const query = deps.query();
    lastKey = JSON.stringify(query);
    const answer = await deps.finishedTasks(query);
    if (mine === request) deps.setFinished(answer);
  }
  async function reload() {
    deps.setLive(await deps.liveTasks());
    liveLoaded = true;
    await requestFinished();
  }
  async function queryChanged() {
    if (!liveLoaded || JSON.stringify(deps.query()) === lastKey) return;
    await requestFinished();
  }
  return { reload, queryChanged };
}

export type BoardGroup = 'attention' | 'active' | 'done' | 'cancelled';
export type BoardTab = 'all' | Exclude<BoardGroup, 'attention'>;

export interface BoardFilter {
  tab: BoardTab;
  repo: string | null;
  q: string;
}

export const BOARD_TABS: readonly { value: BoardTab; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'In progress' },
  { value: 'done', label: 'Done' },
  { value: 'cancelled', label: 'Cancelled' },
];

export const parseTab = (text: string): BoardTab => BOARD_TABS.find((t) => t.value === text)?.value ?? 'all';

export const parsePage = (text: string): number => Math.max(1, Math.floor(Number(text)) || 1);

const GROUP_ORDER: Record<BoardGroup, number> = { attention: 0, active: 1, done: 2, cancelled: 3 };

export function boardGroup(t: TaskDto): BoardGroup {
  if (NEEDS_PERSON_STATES.includes(t.state)) return 'attention';
  if (DONE_STATES.includes(t.state)) return 'done';
  if (t.state === 'cancelled') return 'cancelled';
  return 'active';
}

const byUpdated = (a: TaskDto, b: TaskDto) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt);

export const tasksOfGroup = (live: TaskDto[], group: BoardGroup) =>
  live.filter((t) => boardGroup(t) === group).sort(byUpdated);

const shown =
  ({ tab, repo, q }: BoardFilter) =>
  (t: TaskDto) =>
    boardGroup(t) !== 'attention' &&
    (tab === 'all' || boardGroup(t) === tab) &&
    (!repo || t.repo === repo) &&
    matchesText(t, q);

const rank = (t: TaskDto) => GROUP_ORDER[boardGroup(t)];
const liveOrder = (a: BoardRow, b: BoardRow) => rowGroup(a, rank) - rowGroup(b, rank) || rowUpdated(b) - rowUpdated(a);

export const liveRows = (live: TaskDto[], filter: BoardFilter) => groupRows(live, shown(filter), liveOrder);

export function finishedRows(live: TaskDto[], finished: TaskDto[], filter: BoardFilter): BoardRow[] {
  if (filter.tab === 'active') return [];
  const liveIds = new Set(live.map((t) => t.id));
  return groupRows(
    finished.filter((t) => !liveIds.has(t.id)),
    (t) => t.kind !== 'story' || shown(filter)(t),
    () => 0,
  );
}

export function finishedCount(finished: FinishedTasksDto, tab: BoardTab): number {
  if (tab === 'active') return 0;
  return tab === 'all' ? finished.done + finished.cancelled : finished[tab];
}

export const tabCount = (live: TaskDto[], finished: FinishedTasksDto, filter: BoardFilter) =>
  liveRows(live, filter).length + finishedCount(finished, filter.tab);

export interface BoardLine {
  t: TaskDto;
  epic?: { all: TaskDto[]; open: boolean };
  story?: true;
}

export function tableLines(rows: BoardRow[], isOpen: (epic: TaskDto, all: TaskDto[]) => boolean): BoardLine[] {
  return rows.flatMap((r): BoardLine[] => {
    if (r.kind === 'task') return [{ t: r.task }];
    const open = isOpen(r.epic, r.all);
    return [
      { t: r.epic, epic: { all: r.all, open } },
      ...(open ? r.stories.map((t): BoardLine => ({ t, story: true })) : []),
    ];
  });
}

export function attentionText(t: TaskDto): string {
  switch (t.state) {
    case 'spec_review':
      return t.note ?? 'The spec waits for a review.';
    case 'needs_spec_change':
      return t.error ?? t.note ?? 'The developer agent found a problem in the spec.';
    case 'epic_blocked':
      return t.error ?? 'A story or the sync with the default branch blocks the epic.';
    default:
      return t.error ?? t.note ?? '';
  }
}

export function reviewLink(t: TaskDto): { to: string; title: string } | null {
  if (t.state === 'spec_review')
    return { to: `/tasks/${t.id}#spec`, title: t.kind === 'epic' ? 'Review plan' : 'Review spec' };
  if (t.state === 'epic_blocked') return { to: `/tasks/${t.id}#epic`, title: 'Decide' };
  if (t.state === 'needs_spec_change') return { to: `/tasks/${t.id}#problem`, title: 'Decide' };
  return null;
}
