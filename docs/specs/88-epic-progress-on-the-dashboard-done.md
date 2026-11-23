## Summary

**Problem**
- The dashboard counts the stories of an epic as "merged" ("6/6 merged"). A story does not have a PR, so a person reads this as six merged PRs, which is wrong.
- The counters do not count a skipped story as finished. Thus an epic with a skipped story never shows full progress.

**Idea**
- The dashboard already has one rule for a finished story: it is merged into the epic branch, or a person skipped it. The rule controls when a dependent story can start.
- We use the same rule for the two progress counters and change the word "merged" to "done". Then the numbers agree with the rule, and nobody thinks that they are PRs.

**What the agent will do**
1. Change the two progress counters in `apps/dashboard/src/epic.ts` to count a story as done when it is merged or skipped, and rename their field from "merged" to "done".
2. Change the epic chip text in `apps/dashboard/src/epic.ts` to "epic · D/T done".
3. Change the epic page text in `apps/dashboard/src/components/EpicPanel.vue` to "D/T stories done", and keep the "· N skipped" part.
4. Update the tests in `apps/dashboard/test/epic.test.ts` and `apps/dashboard/test/epic-groups.test.ts` for the new text and the skipped stories.
5. Update the chip requirement in the old board spec `docs/specs/7-the-board-aligns-the-epic-and-story-rows.md` for the new text.

**Result**
- Board chip: "epic · 5/6 merged" → "epic · 6/6 done" (5 merged, 1 skipped).
- Epic page: "5/6 stories merged · 1 skipped" → "6/6 stories done · 1 skipped".

**No change**
- The "Merged" state of the epic task and of a story task, the state badges, and the other texts with "merged" (reports, the replan dialog).
- The total of each counter, the "need you" part, the cost, and the backend.

**Risks and assumptions**
- We do not use the word "ready", because "PR ready" already uses it.
- On the board, a story is skipped when its plan entry has the skip mark; a story with no plan entry is not skipped.

## Goal

The progress of the stories of an epic uses the word "done", and counts a story as done with the same rule as the start of a dependent story: merged or skipped.

## Current behavior

- `epicSummary(all: TaskDto[])` (`apps/dashboard/src/epic.ts`) returns `{ merged, total, needYou }`. `merged` counts `t.state === 'merged'`. `EpicSummary.vue` shows `epicChip(epicSummary(all))`.
- `epicChip()` returns `` `epic · ${s.merged}/${s.total} merged` `` and `needYou`.
- `epicProgress(epic: EpicDto)` returns `{ merged, skipped, total, costUsd }`. `merged` counts plan stories with `!s.skipped && s.state === 'merged'`.
- `EpicPanel.vue:85` shows `{{ progress.merged }}/{{ progress.total }} stories merged`, then `· N skipped` when `progress.skipped > 0`.
- `depDone()` (`apps/dashboard/src/epic.ts`) and `storyDone` (`packages/shared/src/epic.ts`) count a story as finished when `skipped || state === 'merged'`.

## Required behavior

- The chip text is `epic · D/T done`. The panel text is `D/T stories done`, with `· N skipped` when N > 0.
- D counts each story once when it is merged or skipped.

## Requirements

- R1. `epicProgress()` returns `{ done, skipped, total, costUsd }`. `done` is the number of plan stories (`epic.stories`) with `s.skipped || s.state === 'merged'`. `skipped`, `total`, and `costUsd` do not change. The result has no field `merged`.
- R2. `epicSummary()` returns `{ done, total, needYou }`. `done` is the number of tasks with `t.storyPlan?.skipped === true || t.state === 'merged'`. `total` and `needYou` do not change. The result has no field `merged`.
- R3. `epicChip()` takes `{ done, total, needYou }` and returns the text `` `epic · ${done}/${total} done` ``. `needYou` does not change (`N need you` when N > 0, else `null`).
- R4. `EpicPanel.vue` shows `<b>D/T</b> stories done` from `progress.done` and `progress.total`, and `· N skipped` when `progress.skipped > 0`, as now.
- R5. For an epic with 6 plan stories, 5 merged and 1 skipped: `epicProgress()` gives `done: 6, skipped: 1, total: 6`, the panel shows `6/6 stories done · 1 skipped`, and the chip for the 6 story tasks shows `epic · 6/6 done`.
- R6. A story that is skipped and also has the state `merged` counts one time.
- R7. No dashboard text for the progress of stories uses the word "merged". The state labels and the other texts with "merged" do not change.
- R8. R6 of `docs/specs/7-the-board-aligns-the-epic-and-story-rows.md` tells `epic · D/T done` in place of `epic · M/T merged`.
- R9. No comments are added to the code (`apps/factory/test/no-comments.test.ts` passes). `pnpm` lint, type check, and tests of the dashboard pass.

## Design

- In `epicProgress()`, use the same predicate as `depDone()`: `s.skipped || s.state === 'merged'`. A local helper in `apps/dashboard/src/epic.ts` (for example `isDone(skipped, state)`) can serve `depDone()`, `epicProgress()`, and `epicSummary()`, so the rule is in one place.
- `TaskDto` has the skip flag in `storyPlan?.skipped` (`packages/shared/src/api.ts`); `EpicStoryDto` has it in `skipped`.
- Change `EpicPanel.vue` line 85 only. Do not change `EpicSummary.vue`: it passes the result of `epicSummary()` to `epicChip()`.
- No change to `packages/shared`, the factory, or the API.

## Tests

- T1 (`apps/dashboard/test/epic.test.ts`, `epicProgress`): the current case gives `{ done: 2, skipped: 1, total: 3, costUsd: 1.75 }` (one merged, one skipped).
- T2 (`epicProgress`): 6 plan stories, 5 `merged` and 1 `skipped` (state `cancelled`) give `done: 6, skipped: 1, total: 6`. This test fails if a skipped story is not counted.
- T3 (`epicProgress`): a story with `skipped: true` and state `merged` counts one time.
- T4 (`epicChip`): `{ done: 3, total: 3, needYou: 0 }` gives `{ text: 'epic · 3/3 done', needYou: null }`; `{ done: 1, total: 4, needYou: 2 }` gives `{ text: 'epic · 1/4 done', needYou: '2 need you' }`.
- T5 (`epicChip(epicSummary(...))`): 6 story tasks, 5 `merged` and 1 with `storyPlan.skipped: true`, give the text `epic · 6/6 done`.
- T6 (`apps/dashboard/test/epic-groups.test.ts`, `epicSummary`): the current case gives `{ done: 2, total: 4, needYou: 1 }`; add one task with `storyPlan.skipped: true` and a non-merged state, and expect it in `done`.

## Out of scope

- The state labels ("Merged", "PR ready") and the other "merged" texts (reports, the replan dialog text in `EpicPanel.vue`).
- A change to which stories go into `total` (plan stories on the epic page, story tasks on the board).
- The backend rule `storyDone` in `packages/shared/src/epic.ts`.
