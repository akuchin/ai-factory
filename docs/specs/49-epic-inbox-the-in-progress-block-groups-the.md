## Summary

The "In progress" block of the Inbox (`apps/dashboard/src/views/BoardView.vue`) shows epics, stories, and usual tasks as the same cards. It is not clear which stories belong to which epic, and the epic card in `stories_running` adds to the `Coding` count.
The solution groups the cards in horizontal "epic lanes" across the four columns, with a gray "Tasks" lane at the end, and keeps the current board as a "Flat" mode.
The work has three stories:
1. `epic-lanes`: the lane board from end to end (grouping, columns, counts, story key cards, collapse, "Group by epic | Flat" switch), with the lane model in a pure module and unit tests.
2. `lane-header-progress`: the full lane header (progress segments, cost, branch, start time) and the collapsed summary line, plus `+ N more`.
3. `story-wait-text`: the task list sends the plan data of each story (`dependsOn`, `areas`, `skipped`), so a queued story card shows `waitText()`.
Stories 2 and 3 depend only on story 1 and can run at the same time. The "Needs you" block and the tables do not change.

```mermaid
graph TD
  epic-lanes --> lane-header-progress
  epic-lanes --> story-wait-text
```

## Story 1: `epic-lanes` — The "In progress" block groups the cards in epic lanes

Goal: a working "Group by epic" board with a minimal lane header, and a "Flat" mode that is the current board.

Changes:
- New pure module `apps/dashboard/src/lanes.ts` (no Vue): `buildLanes(active, attention)` uses `groupRows()` and returns the epic lanes (sorted by `createdAt`, oldest first) and the last "Tasks" lane (tasks with `kind = task` and stories with an unknown epic). Each lane has 4 columns (Queued, Spec, Coding, Review & QA); a card goes to the column of `taskStage(state, stepState)`. The epic has a card only when it works at a stage itself (not in `stories_running`); that card is marked "epic" (dashed border). Stories in `NEEDS_PERSON_STATES` are in their lane with a tone: `failed` (red) or `waits` (yellow). Column counts: stories and tasks, plus the epic only while it has its own card.
- `laneOpen(epic, stories, storage)`: open when a story needs a person or an agent runs on a story (`activeRunStartedAt`); else the stored choice under `epicOpenKey()`; else collapsed. Do not change `initialOpen()`: the tables use it.
- New components `apps/dashboard/src/components/EpicLane.vue` (lane header and cells) and `apps/dashboard/src/components/LaneCard.vue` (one card), so later stories change them in parallel.
- Lane header: chevron button with `aria-expanded`, a purple `EPIC` mark with an icon, the epic title as a link to the task page, `#N`, and a state chip (`Stories running`, `Blocked`, `Plan in progress`, ...). The "Tasks" lane is gray.
- Story card: `storyKey` as the main label (monospace, epic color); no `#N` and no `epicMark()`. A running card keeps live time and cost. Needs-person cards have no action buttons.
- One header row with the column names and counts above all lanes. Block header: `In progress` with the total, `N epics · N stories · N tasks`, a "Collapse all" button, and a switch `Group by epic | Flat` stored with `readStored`/`writeStored` (key for example `board.inbox.group`). Flat mode renders the current lanes unchanged.
- A collapsed lane shows only its header in this story.
- The board scrolls horizontally in its box at phone width; the lane header wraps.
- Remove `epicMark()` only if no other place uses it.
- Unit tests in `apps/dashboard/test/lanes.test.ts`.

Acceptance:
- In "Group by epic" mode each unfinished epic has a lane with its stories in the columns of their stages; the "Tasks" lane is last.
- No story card shows `epic #N · key`; the story key is the main label.
- An epic in `stories_running` has no card and is not in the `Coding` count; an epic in `spec_running` has a dashed card in `Spec`.
- A failed story shows in its lane with a red border and still in "Needs you" with its actions.
- A lane with no running story and no story that needs a person is collapsed on load unless the stored choice is "open".
- "Flat" shows the current board; the choice survives a reload.
- Unit tests cover the grouping, the order, the unknown epic, the counts, and the initial open state. `pnpm -C apps/dashboard test` and `typecheck` pass.

## Story 2: `lane-header-progress` — The lane header shows the progress and the collapsed lane shows a summary

Goal: the full lane header and the useful collapsed line.

Changes:
- In `EpicLane.vue` header: the epic branch (`t.branch` of the epic, or `factory/epic-N` when it is null), the start time (`createdAt`), `merged / total` and one segment per story colored by state (merged, running, failed, queued) from `epicSummary()` or a new pure helper in `lanes.ts`, and the total cost (epic plus its stories).
- Collapsed lane: one short line under the header with the number of stories in each column, aligned with the columns; when no story is in a column, the epic state (for example `epic PR #212 · review round 1`).
- When one column of a lane has more than 3 cards, show 2 cards and a button `+ N more` that shows all.
- Unit tests for the segments, the cost, the collapsed line, and the `+ N more` limit.

Acceptance:
- An epic lane header shows `merged / total`, one colored segment per story, the cost, the branch, and the start time.
- A collapsed lane shows the story count per column, or the epic state.
- A column with 4 or more cards shows 2 cards and `+ N more`; a click shows all.
- Unit tests pass; `pnpm -C apps/dashboard test` and `typecheck` pass.

## Story 3: `story-wait-text` — A queued story card tells why it waits

Goal: a queued story in a lane shows `waitText()` (for example `after config-holder`).

Changes:
- `TaskDto` (`packages/shared/src/api.ts`) gets `storyPlan: { dependsOn: string[]; areas: string[]; skipped: boolean } | null`, filled in `toTaskDto()` (`apps/factory/src/http/dto.ts`) from `task.story` and `task.storySkipped`. Do not use the name `story`: `TaskDetailDto` already has a field `story`.
- In `lanes.ts`, a helper builds the `StoryView` list of an epic from its story tasks (state is null for a `queued` story with no active run, as in `apps/factory/src/http/epic.ts`) and calls `waitText()`. `LaneCard.vue` shows the text on a queued story card.
- Tests: a factory test for the new DTO field, a dashboard unit test for the wait text.

Acceptance:
- `GET /api/tasks` returns `storyPlan` for each story and `null` for tasks and epics.
- A queued story that waits for a dependency shows `after <key>` on its card.
- All tests and typechecks of the repository pass.
