## Summary

**Problem**
- In the Inbox "In progress" block, an epic lane header shows only the title, the issue number, and the state. The operator cannot see the progress, the cost, the branch, or the start time of the epic.
- A collapsed lane shows nothing under its header, and a column with many cards makes the lane very tall.

**Idea**
- The board already loads all tasks, also the merged stories. The lane keeps the full list of the stories of its epic, so the header can count the merged stories, draw one colored segment for each story, and add the cost of the epic and of all its stories.
- A collapsed lane shows one short line: the number of stories in each column, or the epic state when no story is in a column.
- A column with more than 3 cards shows 2 cards and a "+ N more" button.

**What the agent will do**
1. Add small functions with no screen code to `apps/dashboard/src/lanes.ts` for the segments, the total cost, the branch name, the collapsed line, and the card limit, so that unit tests can check them.
2. Give the lane builder in `lanes.ts` the full task list, so that each epic lane keeps all its stories, also the merged ones.
3. Show the progress, the segments, the cost, the branch, and the start time in the lane header in `apps/dashboard/src/components/EpicLane.vue`, and the short line when the lane is collapsed.
4. Show 2 cards and "+ N more" in a full column in `EpicLane.vue`.
5. Add unit tests in `apps/dashboard/test/lanes.test.ts`.

**Result**
- Header: title and state only → also "3 / 7", a bar of colored segments, the cost, the branch, and "started 2 h ago".
- Collapsed lane: empty → "2 · 1 · 3 · —" under the columns, or "epic PR #212 · review round 1".
- Column with 6 cards: 6 cards → 2 cards and "+ 4 more".

**No change**
- The factory server and the API. The "Needs you" block, the tables, the "Flat" mode, and the story cards (another story of the epic changes the cards).

**Risks and assumptions**
- A skipped or cancelled story gets a fifth, gray "ended" segment, because the four colors of the issue do not fit it.
- In a full column, the cards that need a person or run now show first, so that "+ N more" does not hide a failed story.
- The limit of 3 and 2 cards is a constant of the screen, not a setting of `factory.defaults.yaml`.

## Goal

The epic lane header gives the full status of the epic at one look. A collapsed lane gives a useful one-line summary. A full column stays short.

## Current behavior

- `buildLanes(active, attention)` in `apps/dashboard/src/lanes.ts` groups only the active tasks and the tasks that need a person. `Lane.stories` has no merged, `pr_ready`, or cancelled story. A count of merged stories from it is always 0.
- `EpicLane.vue` shows the chevron, `◆ EPIC`, the title link, `#N`, and the state chip (`laneChip()`). It shows no progress, cost, branch, or start time.
- When the lane is collapsed, `EpicLane.vue` shows only the header.
- Each column shows all its cards.
- `BoardView.vue` calls `buildLanes(active.value, attention.value)`. `tasks.value` has all tasks from `api.tasks()`.
- The factory creates all story rows after the plan approval (`startEpic`), so the task list has each story of the plan, also the stories that did not start.

## Required behavior

### Lane header

- After the state chip: `merged / total`, a bar with one segment for each story of the epic (plan order, task ID order), the total cost, the branch, and the start time.
- `total` counts all stories of the epic, also the fix stories (`fix-N`). `merged` counts the stories in the state `merged`.
- Segment kind of a story:
  - `merged`: the state is `merged`.
  - `failed`: the state is in `NEEDS_PERSON_STATES` (`needsPerson()`).
  - `ended`: the state is `cancelled` or `pr_closed`.
  - `queued`: the state is `queued`.
  - `running`: all other states.
- Each segment has a `title` with the story key and the state title, so a hover tells which story it is.
- The total cost is `epic.costUsd` plus `costUsd` of each story of the epic. The format is `cost()` from `format.ts`.
- The branch is `epic.branch`, or `factory/epic-<issueNumber>` when `epic.branch` is null. It uses the monospace font.
- The start time is `started <ago(createdAt, now)>`, with the full date and time (`dateTime()`) as the `title`.
- On a narrow screen, the header wraps (it already has `flex-wrap`).

### Collapsed lane

- Under the header, one line aligned with the four columns (the same grid as `.lane-row`).
- When the lane has at least one story card in a column: each cell shows the number of story cards in that column (`countOrDash()`: `—` for 0). The epic card does not count.
- When the lane has no story card in any column: one line across the columns with the epic state:
  - `epic PR #<prNumber>` when the epic has a PR, then ` · review round <prRound>` when `prRound > 0`;
  - else the state chip text (`laneChip()`).
- The "Tasks" lane does not collapse and does not change.

### Card limit

- In each column of each lane (also the "Tasks" lane): when the column has more than 3 cards and the person did not expand it, the column shows 2 cards and a button `+ N more`, where N is the number of hidden cards.
- A click on the button shows all cards of that column. The choice stays while the page is open; it is not stored.
- The 2 shown cards are the first cards in this priority: a card with a tone (failed or waits), then a card with a live run (`activeRunStartedAt`), then the others. Inside each priority, the order of the column stays. All cards show in the column order when the column is expanded.

## Requirements

- R1. `epicSegments(stories)` in `lanes.ts` returns one item `{ id, key, kind }` for each story, in the input order, with `kind` from the rules of "Lane header".
- R2. `laneCost(epic, stories)` returns `epic.costUsd` plus the sum of `costUsd` of the stories.
- R3. `laneBranch(epic)` returns `epic.branch`, or `factory/epic-<issueNumber>` when it is null.
- R4. `buildLanes(active, attention, all)` sets `Lane.all` for an epic lane to each story in `all` with `epicId` equal to the epic ID, sorted by task ID. The cells and `Lane.stories` do not change. Without `all`, `Lane.all` equals `Lane.stories`.
- R5. `BoardView.vue` passes `tasks.value` as `all`. The header uses `Lane.all` for `merged / total`, the segments, and the cost.
- R6. `collapsedLine(lane)` returns `{ kind: 'counts', counts: Record<ColumnId, number> }` when the lane has a story card, with the epic card not counted, else `{ kind: 'state', text }` with the text of "Collapsed lane".
- R7. `visibleCards(items, expanded)` returns `{ shown, hidden }`. With `expanded` true or 3 cards or fewer, `shown` is all items and `hidden` is 0. Else `shown` is 2 items by the priority of "Card limit" and `hidden` is `items.length - 2`.
- R8. `EpicLane.vue` shows the header parts of R1–R3 and R5 for an epic lane, the line of R6 when the lane is collapsed, and the button of R7 in each column.
- R9. The button text is `+ N more`. A click expands only that column of that lane.
- R10. `pnpm -C apps/dashboard test` and `pnpm -C apps/dashboard typecheck` pass.

## Design

- `lanes.ts` (no Vue code):
  - `type SegmentKind = 'merged' | 'running' | 'failed' | 'queued' | 'ended'`.
  - `epicSegments`, `laneCost`, `laneBranch`, `collapsedLine`, `visibleCards` as in the requirements.
  - `const CARD_LIMIT = 3` and `const CARDS_WHEN_FULL = 2`. They are screen constants, not pipeline settings.
  - `Lane` gets `all: TaskDto[]`. For the "Tasks" lane, `all` is `[]`.
  - `buildLanes` gets the optional third parameter `all: TaskDto[]`. It groups `all` by `epicId` once.
- `EpicLane.vue`:
  - The header uses `epicSummary(lane.all)` from `epic.ts` for `merged / total`.
  - The segment bar is a flex row of small blocks. The colors come from the existing CSS variables in `style.css`: `--ok` for merged, `--info` for running, `--bad` for failed, `--muted` for queued, `--border` for ended. Do not add new colors.
  - A local `reactive(new Set<ColumnId>())` keeps the expanded columns.
  - The component gets no new props: `lane`, `open`, and `now` are enough.
- `BoardView.vue`: only the call `buildLanes(active.value, attention.value, tasks.value)`.
- `LaneCard.vue` does not change. The story `story-wait-text` changes it.
- Update the "In progress" item of the Inbox in `docs/DECISIONS.md`: the lane header shows the progress, the segments, the cost, the branch, and the start time; a collapsed lane shows the counts or the epic state; a column with more than 3 cards shows 2 and `+ N more`.

## Tests

In `apps/dashboard/test/lanes.test.ts`:

- Segments: stories in the states `merged`, `coding`, `failed`, `queued`, `cancelled`, `spec_running` give the kinds `merged`, `running`, `failed`, `queued`, `ended`, `running`, in the input order.
- Cost: an epic with 1.5 and stories with 0.25 and 0.5 gives 2.25. An epic with no stories gives its own cost.
- Branch: `factory/epic-49` from the epic, and `factory/epic-49` from `issueNumber` 49 when `branch` is null.
- `buildLanes` with `all`: a merged story of the epic is in `Lane.all` and not in the cells. A story of another epic is not in `Lane.all`. Without `all`, `Lane.all` equals `Lane.stories`.
- Collapsed line: a lane with stories in `queued` and `coding` gives the counts `{ queued: 1, spec: 0, coding: 1, reviewing: 0 }`; the epic card in `spec` does not count. A lane with only the epic in `reviewing`, `prNumber` 212 and `prRound` 1 gives `epic PR #212 · review round 1`. With `prRound` 0: `epic PR #212`. With no PR: the chip text.
- Card limit: 3 cards show all with 0 hidden. 4 cards show 2 with 2 hidden. With `expanded`, 6 cards show all. A failed card at position 4 is in the shown cards. A live card comes before a card with no run.

## Out of scope

- The story card content and the wait text of a queued story (story `story-wait-text`).
- A change of the API or of the factory server.
- Storing the expanded state of a column.
- The "Needs you" block, the tables, and the "Flat" mode.
