import { TASK_STATE_INFO, taskStage, type EpicStory, type EpicStoryDto, type TaskDto } from '@ai-factory/shared';
import { epicOpenKey, waitText, groupRows, needsPerson } from './epic';

export const LANE_COLUMNS = [
  { id: 'queued', title: 'Queued' },
  { id: 'spec', title: 'Spec' },
  { id: 'coding', title: 'Coding' },
  { id: 'reviewing', title: 'Review & QA' },
] as const;
export type ColumnId = (typeof LANE_COLUMNS)[number]['id'];
export type CardTone = 'failed' | 'waits' | null;
export interface LaneCardItem {
  task: TaskDto;
  tone: CardTone;
  epic: boolean;
  wait: string | null;
}
export interface Lane {
  kind: 'epic' | 'tasks';
  epic: TaskDto | null;
  stories: TaskDto[];
  all: TaskDto[];
  cells: Record<ColumnId, LaneCardItem[]>;
}

const COLUMN_OF_STAGE: ColumnId[] = ['queued', 'spec', 'spec', 'coding'];

export function columnOf(t: Pick<TaskDto, 'state' | 'stepState'>): ColumnId {
  return COLUMN_OF_STAGE[taskStage(t.state, t.stepState)] ?? 'reviewing';
}

type StoryView = Pick<EpicStoryDto, keyof EpicStory | 'state' | 'skipped'>;

// The same state rule as storyDto() in the factory: a queued story with no run has no state yet.
function storyView(t: TaskDto): StoryView | null {
  if (!t.storyPlan) return null;
  return {
    key: t.storyKey,
    title: t.title,
    body: '',
    acceptance: [],
    dependsOn: t.storyPlan.dependsOn,
    areas: t.storyPlan.areas,
    skipped: t.storyPlan.skipped,
    state: t.state !== 'queued' || t.activeRunId ? t.state : null,
  };
}

const storyViews = (epicId: number, all: TaskDto[]): StoryView[] =>
  all.filter((t) => t.epicId === epicId).flatMap((t) => storyView(t) ?? []);

const emptyCells = (): Record<ColumnId, LaneCardItem[]> => ({ queued: [], spec: [], coding: [], reviewing: [] });

function tone(t: TaskDto): CardTone {
  if (!needsPerson(t)) return null;
  return t.state === 'failed' ? 'failed' : 'waits';
}

function fill(items: LaneCardItem[]): Record<ColumnId, LaneCardItem[]> {
  const cells = emptyCells();
  for (const item of items) cells[columnOf(item.task)].push(item);
  return cells;
}

const card = (task: TaskDto, epic = false, views: StoryView[] = []): LaneCardItem => {
  const view = task.kind === 'story' && !epic ? storyView(task) : null;
  return { task, tone: tone(task), epic, wait: view ? waitText(view, views) : null };
};

export function buildLanes(active: TaskDto[], attention: TaskDto[], all?: TaskDto[]): Lane[] {
  const full = all ?? [...active, ...attention];
  const byEpic = new Map<number, TaskDto[]>();
  for (const t of all ?? []) {
    if (t.epicId === null) continue;
    const list = byEpic.get(t.epicId);
    if (list) list.push(t);
    else byEpic.set(t.epicId, [t]);
  }
  const fromAttention = new Set(attention.map((t) => t.id));
  const rows = groupRows(
    [...active, ...attention],
    () => true,
    () => 0,
  );
  const lanes: Lane[] = [];
  const loose: LaneCardItem[] = [];
  const epics = rows
    .filter((r) => r.kind === 'epic')
    .sort((a, b) => Date.parse(a.epic.createdAt) - Date.parse(b.epic.createdAt) || a.epic.id - b.epic.id);
  for (const row of epics) {
    const views = storyViews(row.epic.id, full);
    const items = [
      ...(taskStage(row.epic.state, row.epic.stepState) === 3 ? [] : [card(row.epic, true)]),
      ...row.all.map((s) => card(s, false, views)),
    ];
    lanes.push({
      kind: 'epic',
      epic: row.epic,
      stories: row.all,
      all: all ? (byEpic.get(row.epic.id) ?? []).slice().sort((a, b) => a.id - b.id) : row.all,
      cells: fill(items),
    });
  }
  for (const row of rows) {
    if (row.kind !== 'task') continue;
    // A usual task that needs a person shows only in "Needs you".
    if (row.task.kind === 'task' && fromAttention.has(row.task.id)) continue;
    loose.push(card(row.task));
  }
  if (loose.length > 0) lanes.push({ kind: 'tasks', epic: null, stories: [], all: [], cells: fill(loose) });
  return lanes;
}

export function columnCounts(lanes: Lane[]): Record<ColumnId, number> {
  const counts: Record<ColumnId, number> = { queued: 0, spec: 0, coding: 0, reviewing: 0 };
  for (const lane of lanes) for (const c of LANE_COLUMNS) counts[c.id] += lane.cells[c.id].length;
  return counts;
}

export function boardSummary(lanes: Lane[]): { epics: number; stories: number; tasks: number } {
  const sum = { epics: 0, stories: 0, tasks: 0 };
  for (const lane of lanes) {
    if (lane.kind === 'epic') sum.epics++;
    for (const c of LANE_COLUMNS)
      for (const { task, epic } of lane.cells[c.id]) {
        if (epic) continue;
        if (task.kind === 'task') sum.tasks++;
        else sum.stories++;
      }
  }
  return sum;
}

const CHIPS: Record<string, string> = {
  queued: 'Queued',
  spec_running: 'Plan in progress',
  spec_review: 'Plan review',
  stories_running: 'Stories running',
  epic_blocked: 'Blocked',
  reviewing: 'Review & QA',
  needs_spec_change: 'Needs plan change',
  stopped: 'Stopped',
  failed: 'Failed',
};

export const laneChip = (epic: Pick<TaskDto, 'state'>): string =>
  CHIPS[epic.state] ?? TASK_STATE_INFO[epic.state].title;

export function laneOpen(epic: TaskDto, stories: TaskDto[], storage: Pick<Storage, 'getItem'> | null): boolean {
  if ([epic, ...stories].some((t) => needsPerson(t) || t.activeRunStartedAt)) return true;
  try {
    return storage?.getItem(epicOpenKey(epic.id)) === 'open';
  } catch {
    return false;
  }
}

export type SegmentKind = 'merged' | 'running' | 'failed' | 'queued' | 'ended';

export function epicSegments(stories: TaskDto[]): { id: number; key: string; kind: SegmentKind; title: string }[] {
  return stories.map((t) => {
    let kind: SegmentKind = 'running';
    if (t.state === 'merged') kind = 'merged';
    else if (needsPerson(t)) kind = 'failed';
    else if (t.state === 'cancelled' || t.state === 'pr_closed') kind = 'ended';
    else if (t.state === 'queued') kind = 'queued';
    return { id: t.id, key: t.storyKey, kind, title: `${t.storyKey}: ${TASK_STATE_INFO[t.state].title}` };
  });
}

export const laneCost = (epic: Pick<TaskDto, 'costUsd'>, stories: Pick<TaskDto, 'costUsd'>[]): number =>
  stories.reduce((sum, s) => sum + s.costUsd, epic.costUsd);

export const laneBranch = (epic: Pick<TaskDto, 'branch' | 'issueNumber'>): string =>
  epic.branch ?? `factory/epic-${epic.issueNumber}`;

export type CollapsedLine = { kind: 'counts'; counts: Record<ColumnId, number> } | { kind: 'state'; text: string };

export function collapsedLine(lane: Lane): CollapsedLine {
  const counts: Record<ColumnId, number> = { queued: 0, spec: 0, coding: 0, reviewing: 0 };
  let any = false;
  for (const c of LANE_COLUMNS)
    for (const item of lane.cells[c.id]) {
      if (item.epic) continue;
      counts[c.id]++;
      any = true;
    }
  if (any) return { kind: 'counts', counts };
  const epic = lane.epic;
  if (!epic) return { kind: 'state', text: '' };
  if (epic.prNumber === null) return { kind: 'state', text: laneChip(epic) };
  return {
    kind: 'state',
    text: `epic PR #${epic.prNumber}${epic.prRound > 0 ? ` · review round ${epic.prRound}` : ''}`,
  };
}

// Screen constants, not pipeline settings.
export const CARD_LIMIT = 3;
export const CARDS_WHEN_FULL = 2;

export function visibleCards(items: LaneCardItem[], expanded: boolean): { shown: LaneCardItem[]; hidden: number } {
  if (expanded || items.length <= CARD_LIMIT) return { shown: items, hidden: 0 };
  const rank = (i: LaneCardItem) => {
    if (i.tone) return 0;
    return i.task.activeRunStartedAt ? 1 : 2;
  };
  const shown = items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index)
    .slice(0, CARDS_WHEN_FULL)
    .sort((a, b) => a.index - b.index)
    .map((x) => x.item);
  return { shown, hidden: items.length - CARDS_WHEN_FULL };
}
