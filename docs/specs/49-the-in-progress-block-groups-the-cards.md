## Summary

**Problem**
- In the Inbox "In progress" block, epics, stories, and usual tasks look the same, the stories of different epics mix, and the epic card makes the "Coding" count one too high.

**Idea**
- One horizontal row ("lane") for each unfinished epic, then a gray "Tasks" lane. The four columns stay and each card stays in the column of its stage, so an epic and its stories show together. The epic has a card only when it does its own work (the plan). Stories that wait for a person also show in their lane, with a colored border. A switch "Group by epic | Flat" keeps the old board.

**What the agent will do**
1. Add `apps/dashboard/src/lanes.ts`, with no screen code, to put cards in lanes and columns, count them, and decide which lanes open on load, so that unit tests can check it.
2. Add `EpicLane.vue` and `LaneCard.vue` in `apps/dashboard/src/components/`, so that later stories of the epic change them in parallel.
3. Change `apps/dashboard/src/views/BoardView.vue` to show the lanes, the totals, "Collapse all", and the switch; and update "Board layout" in `docs/DECISIONS.md`.
4. Add unit tests in `apps/dashboard/test/lanes.test.ts`.

**Result**
- Mixed columns with "epic #47 · key" marks → one lane per epic, the story key as the card label, and correct counts.

**No change**
- "Needs you", "Done", the "Table" view, and the factory server.

**Risks and assumptions**
- The epic itself (running or waiting for a person) also opens its lane on load (open question).
- The lane open choice shares its stored value with the epic rows of the tables.
- Header progress, cost, branch, start time, the collapsed summary line, and the wait reason come in later stories; the "Tasks" lane is always open.

## Goal

A working "Group by epic" mode of the "In progress" block, with a minimal lane header, and a "Flat" mode that is the current board.

## Current behavior

- `BoardView.vue` computes `lanes` from `active` (the tasks that are not in `NEEDS_PERSON_STATES`, not done, not cancelled). A lane has fixed states: Queued `queued`, Spec `spec_running`, Coding `coding` and `stories_running`, Review & QA `reviewing`.
- Each card shows `#N`, live time and cost or the age, the title, `epicMark()` (`epic` or `epic #N · key`), and the rounds.
- The epic card in `stories_running` is in Coding and is in the Coding count.
- The tasks in `NEEDS_PERSON_STATES` show only in "Needs you".
- `epicMark()` is also used by the "Needs you" cards and by the two tables.

## Required behavior

- The "In progress" block has a mode switch `Group by epic | Flat`. The default is "Group by epic". The browser keeps the choice under the key `board.inbox.group` (values `epic`, `flat`).
- "Flat" shows the current board with no change.
- "Group by epic" shows one header row with the four column names and counts, then the epic lanes (oldest `createdAt` first), then the "Tasks" lane.
- Each lane has the four columns. A card goes to the column of `taskStage(state, stepState)`: stage 0 → Queued, stage 1 or 2 → Spec, stage 3 → Coding, stage 4 or more → Review & QA.

## Requirements

R1. `buildLanes(active, attention)` in `apps/dashboard/src/lanes.ts` groups `[...active, ...attention]` with `groupRows()` and returns one epic lane for each epic (`kind = epic`) in the input, sorted by `createdAt`, oldest first. Ties sort by task ID.

R2. The last lane is the "Tasks" lane. It contains the tasks with `kind = task` from `active`, and each story whose epic is not in the input (from `active` or `attention`). The usual tasks of `attention` are not in any lane. When the "Tasks" lane has no cards, `buildLanes` does not return it.

R3. A card goes to the column of `taskStage(state, stepState)` with the mapping of "Required behavior". In a cell, the stories keep the plan order (task ID). The tasks keep the order of the input (most recent update first).

R4. An epic has a card in its lane only when its stage is not 3. Stage 3 of an epic is the phase of its stories (`stories_running`, `epic_blocked`, or a stopped or failed epic with the step `stories_running`). The epic card has the flag `epic: true`, and `LaneCard.vue` shows it with a dashed border.

R5. A card of a task in `NEEDS_PERSON_STATES` has the tone `failed` when the state is `failed`, else the tone `waits`. Other cards have no tone. `LaneCard.vue` shows `failed` with a red border and `waits` with a yellow border. A card with a tone shows no action buttons. The task stays in "Needs you" with its actions.

R6. `columnCounts(lanes)` returns the number of cards in each column across all lanes. It includes the story cards, the task cards, and the epic cards of R4. An epic with no card is not counted.

R7. `boardSummary(lanes)` returns the number of epic lanes, the number of story cards, and the number of task cards. The block header shows `In progress`, the badge with `active.length` (as now), and `N epics · N stories · N tasks` in "Group by epic" mode.

R8. `laneOpen(epic, stories, storage)` returns `true` when a story or the epic itself is in `NEEDS_PERSON_STATES` or has `activeRunStartedAt`. Else it returns `true` for the stored value `open` and `false` for `closed` under `epicOpenKey(epic.id)`. Else it returns `false`. A storage that throws gives the default. `initialOpen()` does not change.

R9. A click on the chevron toggles the lane for the page session and writes `open` or `closed` under `epicOpenKey()`. "Collapse all" closes all epic lanes in the same way. The open state computed on load does not change when the data updates, as in the tables.

R10. The epic lane header shows: a chevron button with `aria-expanded` and an `aria-label`, a purple `EPIC` mark with an icon, the epic title as a link to `/tasks/:id`, `#N`, and a state chip from `laneChip(epic)`. A collapsed lane shows only its header.

R11. `laneChip(epic)` returns: `queued` → `Queued`, `spec_running` → `Plan in progress`, `spec_review` → `Plan review`, `stories_running` → `Stories running`, `epic_blocked` → `Blocked`, `reviewing` → `Review & QA`, `needs_spec_change` → `Needs plan change`, `stopped` → `Stopped`, `failed` → `Failed`. Another state returns the state title from `TASK_STATE_INFO`.

R12. The "Tasks" lane header is gray, says `Tasks`, has no `EPIC` mark, and has no chevron. The lane is always open.

R13. A story card shows `storyKey` as its main label in a monospace font and the epic color. It shows no `#N` and no `epicMark()`. A task card and an epic card show `#N`. All cards show the title and the rounds as now. A card with `activeRunStartedAt` shows the live time and cost; another card shows the age. Each card links to `/tasks/:id`.

R14. The purple epic color is used only for the `EPIC` mark, the lane accent, and the story keys. It is one CSS variable.

R15. At phone width, the lanes box scrolls horizontally, and the lane header wraps.

R16. When `buildLanes` returns no lanes, the block shows "No agent works now." as now.

R17. `epicMark()` stays, because the "Needs you" cards and the tables use it. "Flat" mode still shows it.

R18. `pnpm -C apps/dashboard test` and `pnpm -C apps/dashboard typecheck` pass.

## Design

```mermaid
flowchart LR
  T[tasks from the API] --> A[active]
  T --> N[attention]
  A --> B[buildLanes]
  N --> B
  B --> G[groupRows]
  B --> L[epic lanes, then Tasks lane]
  L --> C[columnCounts]
  L --> S[boardSummary]
  L --> V[EpicLane.vue]
  V --> K[LaneCard.vue]
```

Types in `lanes.ts` (pure TypeScript, no Vue import):

```ts
export const LANE_COLUMNS = [
  { id: 'queued', title: 'Queued' },
  { id: 'spec', title: 'Spec' },
  { id: 'coding', title: 'Coding' },
  { id: 'reviewing', title: 'Review & QA' },
] as const;
export type ColumnId = (typeof LANE_COLUMNS)[number]['id'];
export type CardTone = 'failed' | 'waits' | null;
export interface LaneCardItem { task: TaskDto; tone: CardTone; epic: boolean }
export interface Lane {
  kind: 'epic' | 'tasks';
  epic: TaskDto | null;
  stories: TaskDto[];
  cells: Record<ColumnId, LaneCardItem[]>;
}
export function columnOf(t: Pick<TaskDto, 'state' | 'stepState'>): ColumnId;
export function buildLanes(active: TaskDto[], attention: TaskDto[]): Lane[];
export function columnCounts(lanes: Lane[]): Record<ColumnId, number>;
export function boardSummary(lanes: Lane[]): { epics: number; stories: number; tasks: number };
export function laneChip(epic: Pick<TaskDto, 'state'>): string;
export function laneOpen(epic: TaskDto, stories: TaskDto[], storage: Pick<Storage, 'getItem'> | null): boolean;
```

- `buildLanes` calls `groupRows(all, () => true, () => 0)` and then sorts the epic rows itself. `Lane.stories` is `row.all` (the stories in the input). Because `attention` contains the usual tasks too, `buildLanes` drops the `kind = task` rows that come from `attention`.
- `needsPerson()` from `epic.ts` gives the tone check.
- `BoardView.vue` keeps the `clicked` and `loaded` maps pattern of `isOpen()` for the lanes, with a separate pair of maps, and calls `laneOpen()` with `{ getItem: readStored }`.
- `EpicLane.vue` props: `lane`, `open`, `now`. Event: `toggle`. It renders the header and, when open, one grid row with four cells of `LaneCard`. The shared column header row is in `BoardView.vue`, on the same CSS grid (four equal columns with a minimum width), so the cells align with it.
- `LaneCard.vue` props: `item`, `now`. It uses `duration`, `cost`, `ago`, `taskWorkMs` from `format.ts`.
- The mode is a `ref` read from `readStored('board.inbox.group')` (anything other than `flat` is `epic`), written with `writeStored` on change. The switch uses the existing `segmented` style with `aria-pressed`.
- `docs/DECISIONS.md`, "Board layout": item 2 tells about the epic lanes, the "Tasks" lane, the switch, and the story cards that wait for a person.

## Tests

In `apps/dashboard/test/lanes.test.ts`, with the task fixture of `epic-groups.test.ts`:

- T1 (R1): two epics with `createdAt` in reverse input order give lanes oldest first; the "Tasks" lane is last.
- T2 (R2): a story with an unknown `epicId` goes to the "Tasks" lane; a usual task from `attention` is in no lane; with no usual tasks there is no "Tasks" lane.
- T3 (R3): `columnOf` for `queued`, `spec_running`, `spec_review`, `coding`, `reviewing`, and `failed` with step `reviewing`; the stories in a cell sort by ID.
- T4 (R4): an epic in `stories_running` has no card; an epic in `spec_running` has a card in Spec with `epic: true`; an epic in `epic_blocked` has no card.
- T5 (R5): a failed story has the tone `failed` in the column of its step; a story in `spec_review` has the tone `waits` in Spec.
- T6 (R6, R7): the Coding count does not include an epic in `stories_running`; the Spec count includes an epic in `spec_running`; `boardSummary` counts epics, stories, and tasks.
- T7 (R8): open for a running story, a story that needs a person, and a running epic; stored `open` opens; stored `closed` with nothing running stays closed; no stored value gives closed; a throwing storage gives closed.
- T8 (R11): `laneChip` for `stories_running`, `epic_blocked`, `spec_running`.

## Out of scope

- Progress segments, `merged / total`, total cost, epic branch, and start time in the lane header (story `lane-header-progress`).
- The short summary line of a collapsed lane (story `lane-header-progress`).
- `waitText()` on a queued story card and any change in `apps/factory` (story `story-wait-text`).
- The `+ N more` button for a cell with more than 3 cards.
- Changes to "Needs you", "Done", the "Table" view, and `initialOpen()`.
