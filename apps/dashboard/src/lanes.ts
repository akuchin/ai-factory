import { TASK_STATE_INFO, taskStage, type TaskDto } from '@ai-factory/shared';
import { epicOpenKey, groupRows, needsPerson } from './epic';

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
}
export interface Lane {
  kind: 'epic' | 'tasks';
  epic: TaskDto | null;
  stories: TaskDto[];
  cells: Record<ColumnId, LaneCardItem[]>;
}

const COLUMN_OF_STAGE: ColumnId[] = ['queued', 'spec', 'spec', 'coding'];

export function columnOf(t: Pick<TaskDto, 'state' | 'stepState'>): ColumnId {
  return COLUMN_OF_STAGE[taskStage(t.state, t.stepState)] ?? 'reviewing';
}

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

const card = (task: TaskDto, epic = false): LaneCardItem => ({ task, tone: tone(task), epic });

export function buildLanes(active: TaskDto[], attention: TaskDto[]): Lane[] {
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
    const items = [
      ...(taskStage(row.epic.state, row.epic.stepState) === 3 ? [] : [card(row.epic, true)]),
      ...row.all.map((s) => card(s)),
    ];
    lanes.push({ kind: 'epic', epic: row.epic, stories: row.all, cells: fill(items) });
  }
  for (const row of rows) {
    if (row.kind !== 'task') continue;
    // A usual task that needs a person shows only in "Needs you".
    if (row.task.kind === 'task' && fromAttention.has(row.task.id)) continue;
    loose.push(card(row.task));
  }
  if (loose.length > 0) lanes.push({ kind: 'tasks', epic: null, stories: [], cells: fill(loose) });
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
