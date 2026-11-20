## Summary

**Problem**
- A PR that waits for a person can get a merge conflict when the default branch changes. The factory does not see it, and the dashboard shows the PR as ready.

**Idea**
- The factory already reads each waiting PR from GitHub on each poll. GitHub also tells if the PR can merge. We read this value, keep a conflict mark on the task in the database, and show it on the board card and the task page.
- GitHub sometimes answers "not known yet" while it calculates. Then the factory keeps the last mark, so the badge does not flicker.

**What the agent will do**
1. Read the merge state and the base branch name of the PR in `apps/factory/src/github/github.ts`, so that the poller knows about a conflict.
2. Add a database migration in `apps/factory/migrations/` and store functions that keep the conflict mark (the name of the base branch) on the task.
3. Set or clear the mark in the PR check of the poller (`apps/factory/src/poller.ts`), with no signal to the workflow.
4. Add a simulation marker for a conflict to the simulated PR (`apps/factory/src/github/simulated-pr.ts`, `apps/factory/src/agent/sim-script.ts`), so that a demo and a test can show the badge.
5. Send the mark to the dashboard in the task data, and show a "Conflict with <base>" badge in `LaneCard.vue` and `TaskView.vue`.
6. Record the decision in `docs/DECISIONS.md` and the marker in `README.md`.

**Result**
- Before: a PR with a conflict looks like a usual ready PR. After: the card and the task page show "Conflict with main" (or the other base branch), and the badge goes away when the PR is clean again.

**No change**
- The workflow, the task states, the PR rounds, and the triage. No "Resolve conflicts" button and no sync of the branch (other stories of the epic do this). No new pipeline setting.

**Risks and assumptions**
- Only the PR of the main repository gets the mark. The extra repositories of a task (the `with` repositories) have no mark in this story.
- The badge shows only while the task waits in "PR ready". A merged or closed PR shows no badge.
- GitHub calculates the merge state in the background, so the mark can come one poll late.

## Goal

The factory knows that a PR in `pr_ready` cannot merge because of a conflict with its base branch, and a person sees it on the dashboard. This is part B (detection) of epic #58. The workflow does not react to the mark in this story.

## Current behavior

- `GitHub.pullRequestEnd()` (`apps/factory/src/github/github.ts`) reads `pulls.get` and returns only `open`, `mergedAt`, and `closedAt`. It ignores `mergeable`, `mergeable_state`, and `base.ref`.
- `Poller.prEvent()` (`apps/factory/src/poller.ts`) uses the result only for the merge, the close, the reopen, and the reviews.
- The `tasks` table has no conflict data. `FollowedPr` (`apps/factory/src/domain/task.ts`) and `listFollowedPrs()` (`apps/factory/src/db/store.ts`) have no conflict field.
- A simulated PR (`prNumber: null`) gets only a review from `simulatedReviewIds()`. It cannot have a conflict.
- `TaskDto` (`packages/shared/src/api.ts`) and `toTaskDto()` (`apps/factory/src/http/dto.ts`) have no conflict field. `LaneCard.vue` and `TaskView.vue` show no conflict.

## Required behavior

- On each poll, for each followed PR of a task in `pr_ready` that is open and not merged, the poller reads the merge state:
  - `mergeable_state` is `dirty`: the task gets the mark with the base branch name (`base.ref`).
  - `mergeable` is `null`, or `mergeable_state` is `unknown`: the mark does not change.
  - Another state (`clean`, `unstable`, `blocked`, `behind`, `has_hooks`, `draft`): the mark is removed.
- The poller writes to the database only when the mark changes. A write sends the `tasks` change to the dashboard.
- The poller sends no signal for the mark. The merge, close, reopen, and review events work as now. A failed mark write does not stop the event of the same PR.
- A merged PR clears the mark.
- The dashboard shows "Conflict with <base>" on the board card and on the task page of a task in `pr_ready` with the mark.
- A simulated PR with the marker `sim:conflict` has a conflict with its base branch (`main` for a usual task) while it is in `pr_ready`.

## Requirements

- **R1** `pullRequestEnd()` also returns `mergeable: boolean | null`, `mergeableState: string | null`, and `baseRef: string` from `pulls.get`. The other callers (`temporal/pull-request.ts`, `temporal/epic.ts`) work as now.
- **R2** A new migration `apps/factory/migrations/0021_pr_conflict.sql` adds `tasks.pr_conflict_base text null`. `null` means no conflict. A value is the name of the base branch of the conflict. Old files of the migrations do not change.
- **R3** The store has `setPrConflict(taskId, base: string | null)`. It writes the column and calls `notify('tasks')` only when a row changed. `listFollowedPrs()` returns `prConflictBase` in `FollowedPr`. The task read returns `prConflictBase` in `Task`.
- **R4** A pure function `nextConflictBase(current, state)` (in `apps/factory/src/poller.ts` or a small module next to it) gives the new mark: `dirty` → `baseRef`; `mergeable: null` or `unknown` → `current`; another state → `null`.
- **R5** In `prEvent()`, for an open, not merged PR with `pr.state === 'pr_ready'`, the poller calls `setPrConflict()` when `nextConflictBase()` differs from `pr.prConflictBase`. The poller does not call it for other states. An error of the write is logged, and the review check of the same PR continues.
- **R6** When the poller saves a merge (`setPrEnd` with `mergedAt`), `pr_conflict_base` becomes `null` in the same update.
- **R7** The poller sends no Temporal signal for a change of the mark. `PrEvent` does not change.
- **R8** `sim-script.ts` gets a key `merge` with the outcomes `clean` (default) and `dirty`, and the marker `sim:conflict` (`merge: [dirty]`). `simulated-pr.ts` exports `simulatedMergeState(issueBody)`: `dirty` or `clean`. For a simulated PR in `pr_ready`, the poller uses it with the base `tasks.base_branch`, or `main` when it is null (a simulated PR has no GitHub data, and the poller does not read the default branch), and the same rule as R4. `listFollowedPrs()` also returns `baseBranch` for this. A bad script gives `clean`.
- **R9** `TaskDto` gets `prConflictBase: string | null`. `toTaskDto()` sends the value only when the task state is `pr_ready`, else `null`.
- **R10** `LaneCard.vue` and `TaskView.vue` show a badge "Conflict with <prConflictBase>" when `task.prConflictBase` is not null. The badge uses the warning or error tone of the existing badges.
- **R11** `docs/DECISIONS.md` gets the decision "PR conflict mark" with the date 2026-11-20: the rule of R4, the storage of the base name, no signal in this story, and only the main repository. `README.md` adds `sim:conflict` to the table of the markers.
- **R12** `pnpm test` passes. The workflow code (`apps/factory/src/temporal/`) does not change, except types that follow from R1.

## Design

```mermaid
flowchart TD
  P[Poller: followed PR] --> G[pulls.get]
  G -->|merged| M[merged event, clear mark]
  G -->|open and pr_ready| C{mergeable_state}
  C -->|dirty| S[mark = base.ref]
  C -->|mergeable null or unknown| K[keep mark]
  C -->|other| X[mark = null]
  S --> W{changed?}
  X --> W
  W -->|yes| DB[setPrConflict, notify tasks]
  W -->|no| R[review check as now]
  DB --> R
  K --> R
```

- GitHub: `pulls.get` already returns `mergeable`, `mergeable_state`, and `base.ref`. A call of `pulls.get` makes GitHub start the calculation, so the next poll gets a value. No new API call.
- One column holds both the mark and the base name. The badge needs the base name, and a usual task has `base_branch` null (the default branch), so the poller saves `base.ref` from GitHub.
- The comparison with `pr.prConflictBase` from `listFollowedPrs()` prevents a write and a dashboard update on each poll.
- The DTO hides the mark outside `pr_ready`, so an old mark never shows on a task in another state. The stories `pr-conflict-round` and `pr-round-sync` read the mark from the store.
- The simulated PR follows the `sim` script rules (decision "Simulation triggers"): no new regular expression on the issue text outside `sim-script.ts`.
- The test fakes of `pullRequestEnd` (`apps/factory/test/helpers/`, `poller.test.ts`) return the new fields, with `mergeable: true`, `mergeableState: 'clean'` as the default.

## Tests

- `poller.test.ts`:
  - A PR in `pr_ready` with `mergeable_state: dirty` and `base.ref: main` calls `setPrConflict(task, 'main')`, and sends no signal.
  - A PR with the mark and `clean` calls `setPrConflict(task, null)`.
  - A PR with the mark and `mergeable: null` does not call `setPrConflict`.
  - No write when the mark does not change.
  - A PR in `pr_closed` or a merged PR does not set the mark. A merged PR still sends `merged`.
  - A failed `setPrConflict` still sends a new review of the same PR.
  - A simulated PR with `sim:conflict` in `pr_ready` gets the mark `main`. A story with `base_branch` `factory/epic-1` gets the mark `factory/epic-1`.
- A unit test of `nextConflictBase()` for `dirty`, `clean`, `behind`, `unknown`, and `mergeable: null`.
- `sim-script` test: `sim:conflict` gives `merge: [dirty]`. No marker gives `clean`.
- `github.test.ts`: `pullRequestEnd()` maps `mergeable`, `mergeable_state`, and `base.ref`.
- Store test (with the test database, as the other store tests): `setPrConflict` writes, notifies only on a change, `listFollowedPrs` returns the value, and `setPrEnd` with a merge clears it.
- `dto.test.ts`: `prConflictBase` is sent for `pr_ready` and is `null` for `merged` and `pr_closed`.

## Out of scope

- The sync of the task branch before a push, the conflict round, and `maxConflictRounds` (stories `push-sync-clean`, `push-sync-conflict`).
- The `prConflict` setting, the "Resolve conflicts" button, and a signal to the workflow (story `pr-conflict-round`).
- The sync before the triage of a PR round (story `pr-round-sync`) and the triage rules (story `triage-conflict-rules`).
- A mark for the PRs of the `with` repositories, and for the stories and the final PR of an epic outside `pr_ready`.
- A change of `docs/PIPELINE.md`: this story adds no pipeline setting.
