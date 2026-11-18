## Summary

**Problem**
- The board shows epics, their stories, and usual tasks in one flat list. The stories of one epic are not together. With two or more epics, the list is difficult to read.

**Idea**
- In the two tables of the board, each story moves below the row of its epic, with an indent, in the order of the plan. The epic row gets a button that hides and shows its stories. A hidden group shows a short summary on the epic row: how many stories are merged, and how many need a person.
- The browser remembers the choice for each epic. An epic with a story that needs a person always opens on page load, so the person sees the story.

**What the agent will do**
1. Add a small grouping module to the dashboard (`apps/dashboard/src/epic.ts`) that puts each story under its epic, sorts the groups, and counts the summary, so both tables use the same rules.
2. Change the "Table" view and the "Done" table in `apps/dashboard/src/views/BoardView.vue` to show the groups, the indent, and the open/close button.
3. Keep the open/close choice of each epic in the browser storage.
4. Add unit tests for the grouping module in `apps/dashboard/test/`.
5. Update the "Epics → Dashboard" part of `docs/DECISIONS.md`, so it tells how the board groups the stories.

**Result**
- Before: the stories of an epic are mixed with other tasks. After: they show directly below their epic, and one click hides them.

**No change**
- The "Needs you" cards and the "In progress" lanes: each story stays a separate card with its epic mark.
- The factory server, the API, and the database. The epic page.

**Risks and assumptions**
- The plan order comes from the creation order of the story tasks: the factory creates them in plan order at plan approval. After a replan, a new story comes after the old ones.
- The progress counts all stories of the epic that the board knows, also the fix stories from the review of the final PR.
- If a story is in a table and its epic is not, the epic row shows too, as context (the same rule as for the filters).
- This changes the decision "the board shows the epic as one card" in `docs/DECISIONS.md` for the two tables only.
- The current branch `factory/5` does not have the epic code of `master`. The code step must start from `master` or merge it first.

## Goal

A person reads the board with many epics and sees which stories belong to which epic, in the order of the plan, and can hide the stories of an epic.

## Current behavior

- `apps/dashboard/src/views/BoardView.vue` gets all tasks from `GET /api/tasks`. Each `TaskDto` has `kind` (`task`, `epic`, `story`), `epicId` (the epic task of a story), and `storyKey`.
- The "Table" view (`tableRows`) filters the tasks by group ("All", "Needs you", "In progress", "Done", "Cancelled") and sorts them by group (`GROUP_ORDER`) and then by `updatedAt`, newest first.
- The "Done" table of the "Inbox" view (`finishedRows`) shows the tasks in `pr_ready`, `pr_closed`, `merged`, and with the check box also `cancelled`, sorted by `updatedAt`. It shows 5 rows first (`DONE_PREVIEW`).
- A story row shows only the mark `epic #N · <key>` (`epicMark()` in `apps/dashboard/src/epic.ts`).
- `upsertStories()` in `apps/factory/src/db/store.ts` creates all story tasks at plan approval, one by one, in the order of `plan.stories`. So the task ID order of the stories of one epic is the plan order. Fix stories (`fix-…`, `sync-…`) come later.

## Required behavior

- In the "Table" view and in the "Done" table, a story shows directly below the row of its epic, with an indent. Usual tasks do not change.
- The epic row has a button with a chevron and `aria-expanded`. A click hides or shows the stories of the epic.
- When the stories are hidden, the epic row shows the progress (`5/9 merged`) and the number of stories that need a person.
- The choice stays after a reload of the page.
- The "Needs you" cards and the "In progress" lanes do not change.

```mermaid
flowchart TD
    tasks["tasks from the API"] --> filter["filter of the view"]
    filter --> group["put each matching story under its epic"]
    group --> ctx["add the epic row when only its stories match"]
    ctx --> sort["sort the top rows; sort stories by plan order"]
    sort --> state{"epic open?"}
    state -- yes --> rows["epic row + story rows"]
    state -- no --> summary["epic row with summary"]
```

## Requirements

R1. In the "Table" view, each story with `epicId = E` shows directly below the row of the epic `E`, and not at another position. The story rows of one epic sort by task ID, ascending (the plan order).

R2. A story row has an indent (a left padding of 12 to 16 px on the task cell) and keeps its mark `epic #N · <key>`.

R3. The usual tasks (`kind = task`) show as now: one row each, with no indent and no button.

R4. In the "Table" view, the top rows (usual tasks and epic groups) sort by group and then by `updatedAt`, newest first, as now. For an epic group, the group is the most urgent group (lowest `GROUP_ORDER`) of the epic and its shown stories, and `updatedAt` is the most recent `updatedAt` of the epic and its shown stories.

R5. With a filter in the "Table" view: the epic row shows when the epic or one of its stories matches the filter. Under the epic, only the stories that match the filter show. The counts on the filter tabs do not change (they count tasks, as now).

R6. The epic row has a button before the title. The button shows a chevron (right when closed, down when open), has `aria-expanded="true"` or `"false"`, and has an `aria-label` that tells "Show stories" or "Hide stories". A click on it hides or shows the story rows of this epic. A click on it does not open the task page.

R7. A closed epic row shows the progress `<merged>/<total> merged` and, when the count is more than 0, `<n> need you`. `total` is the number of story tasks of the epic in the task list. `merged` is the number of these stories in the state `merged` (a skipped story does not count as merged). `n` is the number of these stories in a state of `NEEDS_PERSON_STATES`. The counts use all stories of the epic, not only the shown stories.

R8. The default state of an epic is open, except for an epic in `merged` or `cancelled`: it is closed.

R9. A click on the button writes the choice to `localStorage`, key `board.epic.<epic task ID>`, value `open` or `closed`. On page load, the board uses this value in place of the default. When `localStorage` is not available, the board uses the default and the button still works for the page session.

R10. On page load, an epic with one or more stories in `NEEDS_PERSON_STATES` is open, also when the stored value is `closed`. This rule does not write to `localStorage`. After a click in the same page session, the click decides, also after a live update of the tasks.

R11. The "Done" table uses the same grouping as R1, R2, R3, R6 to R10: a story in the table shows below its epic row. When the epic is not in the table (for example, the epic is still running), the epic row shows as context, with its state badge. The top rows sort by the most recent `updatedAt` of the group.

R12. The "Done" table shows 5 top rows first. An epic group (the epic row and its stories) counts as one row. The "Show N more" button counts top rows.

R13. The "Needs you" cards and the "In progress" lanes do not change: a story is a separate card with the mark `epic #N · <key>`.

R14. At a phone width (360 px), the epic row, the button, and the story rows show with no horizontal overflow of the page beyond the current table behavior. The button has a click area of at least 32 × 32 px.

R15. `docs/DECISIONS.md`, section "Epics" → "Dashboard", tells: the two tables of the board group the stories under the epic row with open and close, the plan order, the filter rule, the default state, the stored choice, and the rule of R10. The cards of "Needs you" and "In progress" keep the mark.

## Design

### Grouping module

Add to `apps/dashboard/src/epic.ts` (or a new file `apps/dashboard/src/epic-groups.ts`) pure functions with no Vue code:

- `type BoardRow = { kind: 'task'; task: TaskDto } | { kind: 'epic'; epic: TaskDto; stories: TaskDto[]; all: TaskDto[] }`.
  `stories`: the shown stories, sorted by `id`. `all`: all stories of the epic in the task list (for the summary).
- `groupRows(tasks: TaskDto[], match: (t: TaskDto) => boolean, order: (a: BoardRow, b: BoardRow) => number): BoardRow[]`.
  1. Index the stories by `epicId`.
  2. A usual task that matches is a `task` row.
  3. An epic is an `epic` row when it matches or when one of its stories matches. `stories` = its matching stories.
  4. A story with an `epicId` that is not in the list (not expected) is a `task` row, so no task disappears.
  5. Sort the rows with `order`.
- `rowGroup(row)` and `rowUpdated(row)` give the values of R4 for a row (for a `task` row, the values of the task).
- `epicSummary(all: TaskDto[]): { merged: number; total: number; needYou: number }` for R7. Count `merged` by `state === 'merged'`. If `TaskDto` has a skipped flag for a story, do not count a skipped story as merged.

### Open and close state

In `BoardView.vue` (or a small composable `apps/dashboard/src/composables/useEpicOpen.ts`):

- `initial(epic, all)`: if a story of `all` needs a person → open (R10). Else the stored value of `board.epic.<id>` (R9). Else the default of R8.
- A reactive `Map<number, boolean>` keeps the state of the page session. An epic gets its initial value the first time the board shows it. A click sets the value in the map and in `localStorage`, in a `try`/`catch` as `setView()` does now.

### Template

- "Table" view: `tableRows` becomes `groupRows(tasks, filterMatch, byGroupThenUpdated)`. The template loops over the rows. An `epic` row renders the current row markup plus the button and, when closed, the summary under the title. When open, the story rows follow, each with the class `story-row` (indent). Use one `<tbody>` and `<template v-for>`, so the table columns stay the same. Keep `tableRowLinks` logic for the action button of each rendered task.
- "Done" table: `finishedRows` becomes `groupRows(tasks, finishedMatch, byUpdatedRow)` and then `slice(0, DONE_PREVIEW)` on top rows. `finishedTotal` counts top rows.
- The "No tasks." line shows when `groupRows` returns no rows.
- CSS: `.story-row .task-cell { padding-left: 14px }` (or a left border of the same width), and `.chevron` button with `min-width: 32px; min-height: 32px`. No new media query is necessary, if the table box keeps its scroll behavior.

## Tests

Add `apps/dashboard/test/epic-groups.test.ts` (Vitest, as `epic.test.ts`):

- T1 (R1, R3): tasks `[task A, epic E, story s2 (id 12), story s1 (id 11), task B]` → rows are A, E with stories `[s1, s2]`, B in the given order function; no story is a top row.
- T2 (R4): an epic with an old `updatedAt` and a story with the newest `updatedAt` sorts before a task with a middle `updatedAt`. An epic with a story in `spec_review` sorts in the "Needs you" group.
- T3 (R5): filter "Needs you": the epic in `stories_running` with one story in `failed` and one in `coding` → the epic row shows with only the failed story.
- T4 (R5): filter "In progress" with no matching story and an epic that matches → the epic row shows with no stories.
- T5 (R7): `epicSummary` of stories in `merged`, `merged`, `coding`, `spec_review` → `{ merged: 2, total: 4, needYou: 1 }`.
- T6 (R8 to R10): `initial()` with a fake storage: running epic → open; merged epic → closed; stored `closed` → closed; stored `closed` and a story in `failed` → open; storage that throws → default.
- T7 (R11): the "Done" match with a running epic and one merged story → one epic row with the story.
- T8 (R12): 6 usual done tasks and 1 epic group with 3 stories → 7 top rows; the preview shows 5 top rows.
- T9 (R4 orphan rule): a story with an unknown `epicId` is a top row.

Run `pnpm --filter @ai-factory/dashboard test` and the type check of the dashboard. Manual check: open the board at 360 px width and check R14.

## Out of scope

- Grouping in the "Needs you" cards and the "In progress" lanes.
- A plan position field in the API. The board uses the task ID order. If a replan order must be exact, a later task adds the position to `TaskDto`.
- Changes to the epic page, the factory server, or the database.
- Grouping the stories of an epic across repositories in a different way: a story has the repository of its epic.
