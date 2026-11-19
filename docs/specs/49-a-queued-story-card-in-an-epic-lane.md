## Summary

**Problem**
- In the Inbox "In progress" block, a queued story card in an epic lane does not tell why the story waits. The operator must open the epic page to see "after config-holder" or "area busy".

**Idea**
- The task list that the dashboard loads gets the plan data of each story: the stories that it waits for, the files that it changes, and whether a person skipped it.
- The dashboard already has a function that builds the wait text on the epic page. The lanes call the same function with the stories of the epic from the full task list, so merged stories count as done. The card shows the text.

**What the agent will do**
1. Add a plan field to the task data in `packages/shared/src/api.ts`, and fill it in `apps/factory/src/http/dto.ts` (the conversion of a stored task to browser data), so that the board knows the dependencies of each story.
2. Compute the wait text of each queued story card in `apps/dashboard/src/lanes.ts`, from all stories of the epic, merged ones included.
3. Give the full task list to the lanes in `apps/dashboard/src/views/BoardView.vue`.
4. Show the text under the title of a queued story card in `apps/dashboard/src/components/LaneCard.vue`.
5. Add tests in the factory and the dashboard.

**Result**
- Queued story card: key and title only → key, title, and a gray line such as "after config-holder", "area busy: dto.ts (epic-lanes)", or "story limit: 2 running".

**No change**
- The epic page, the "Needs you" block, the "Flat" mode, the tables, the workflow, and the database.

**Risks and assumptions**
- The task list response gets three small fields for each story. Two untyped fields that the response sent by accident (the raw plan and the skip flag) are removed. No dashboard code reads them.
- A dependency that the person cannot see is counted as not done, the same as on the epic page.

## Goal

A queued story card in an epic lane of the Inbox board shows `waitText()` (for example `after config-holder`).

## Current behavior

- `GET /api/tasks` returns `toTaskDto(task)` for each task. `toTaskDto()` (`apps/factory/src/http/dto.ts`) spreads the stored `Task`, so the JSON also has the untyped fields `story` (the `EpicStory` of the plan) and `storySkipped`. `TaskDto` does not declare them. The dashboard does not read them.
- `TaskDetailDto` has its own field `story` (a `StoryRefDto`), which overwrites the spread value on `GET /api/tasks/:id`.
- `waitText(story, stories)` (`apps/dashboard/src/epic.ts`) takes `EpicStoryDto` values. Only `EpicPanel.vue` uses it, with the stories of `EpicDto`.
- `buildLanes(active, attention)` (`apps/dashboard/src/lanes.ts`) gets only the active tasks and the tasks that need a person. Merged and skipped stories are not in these lists.
- `LaneCard.vue` shows the story key, the live time or the update time, the title, and the rounds. It shows no wait text.

## Required behavior

- `TaskDto` has `storyPlan: { dependsOn: string[]; areas: string[]; skipped: boolean } | null`. It is not null for each story task with a plan story, and null for the other tasks.
- A card of a story in the `queued` state with no active run shows the wait text of `waitText()` in the lane. When `waitText()` returns null, the card shows no wait line.
- The wait text uses all story tasks of the epic in the full task list, so a merged or skipped dependency counts as done.

## Requirements

- R1. `TaskDto` in `packages/shared/src/api.ts` has the field `storyPlan: { dependsOn: string[]; areas: string[]; skipped: boolean } | null`.
- R2. `toTaskDto()` sets `storyPlan` to `{ dependsOn: task.story.dependsOn, areas: task.story.areas, skipped: task.storySkipped }` when `task.story` is not null, else to `null`.
- R3. The output of `toTaskDto()` has no keys `story` and `storySkipped`. `GET /api/tasks/:id` still returns `story` as a `StoryRefDto` (or null) for a story.
- R4. `GET /api/tasks` returns `storyPlan` not null for each story with a plan story, and `null` for each task and each epic.
- R5. `LaneCardItem` in `lanes.ts` has the field `wait: string | null`.
- R6. `buildLanes(active, attention, all)` gets a third argument: the full task list of the board. `BoardView.vue` passes `tasks.value`. When `all` is not given, it is `[...active, ...attention]`.
- R7. For a story card in an epic lane, `wait` is `waitText(view, views)`. `views` are the story tasks in `all` with the same `epicId` and `storyPlan` not null, mapped to `EpicStoryDto`-like objects: `key = storyKey`, `dependsOn` and `areas` from `storyPlan`, `skipped = storyPlan.skipped`, and `state = null` when the task is `queued` with no `activeRunId`, else the task state (the same rule as `storyDto()` in `apps/factory/src/http/epic.ts`).
- R8. `wait` is null for an epic card, a usual task card, and a story with `storyPlan` null.
- R9. `LaneCard.vue` shows `item.wait` in a gray small line under the title when it is not null.
- R10. All tests and typechecks of the repository pass.

## Design

```mermaid
flowchart LR
  T[Task in store] -->|toTaskDto| D[TaskDto with storyPlan]
  D -->|GET /api/tasks| B[BoardView tasks]
  B -->|active, attention, all| L[buildLanes]
  L -->|storyViews of the epic| W[waitText]
  W --> C[LaneCardItem.wait]
  C --> V[LaneCard.vue]
```

- `dto.ts`: destructure `story` and `storySkipped` out of the task with `prReviewId`, and add `storyPlan`. The type of `waitText()` takes `EpicStoryDto`. Widen its parameters to the fields that `storyWait()` reads: `Pick<EpicStoryDto, 'key' | 'dependsOn' | 'areas' | 'state' | 'skipped'>`. `EpicPanel.vue` does not change.
- `lanes.ts`: add a helper `storyViews(epicId, all)` that returns the views of R7, and a helper that maps one story task to its view. In `buildLanes`, compute the views once for each epic lane, and set `wait` in `card()` for each story card. `waitText()` returns null for a story that has a state, so only a queued story with no run gets a text.
- A story that is not in `all` (the person cannot see its repository) is a missing dependency. `storyWait()` counts it as not done, as on the epic page.
- `BoardView.vue`: `buildLanes(active.value, attention.value, tasks.value)`.
- `LaneCard.vue`: `<div v-if="item.wait" class="sub small">{{ item.wait }}</div>` under the title.
- Test helpers that build a `TaskDto` (for example `apps/factory/test/helpers/typed-fakes.ts` and the dashboard tests) add `storyPlan` where the type needs it.

## Tests

- Factory (`apps/factory/test`): `toTaskDto()` of a story with a plan story returns `storyPlan` with the dependencies, the areas, and the skip flag, and has no keys `story` and `storySkipped`. `toTaskDto()` of a task and of an epic returns `storyPlan: null` (R2, R3).
- Factory HTTP test: `GET /api/tasks` returns `storyPlan` for a story and `null` for a task and an epic (R4).
- Dashboard (`apps/dashboard/test/lanes.test.ts`):
  - A queued story with no run that depends on a running story gets `wait = 'after <key>'` (R7).
  - A queued story whose dependency is merged and in `all` only (not in `active`) gets no `after` text; with a running story on a common area it gets `area busy: ...` (R6, R7).
  - A skipped dependency counts as done (R7).
  - A running story, an epic card, and a usual task have `wait = null` (R8).

## Out of scope

- The lane header progress, cost, branch, start time, and the collapsed summary (story `lane-header-progress`).
- A change of the wait rules in `storyWait()`.
- The "Flat" mode cards and the "Needs you" block.
