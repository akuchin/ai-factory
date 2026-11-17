## Summary

**Problem**
- The board shows "label removed" on all tasks in "Done". Nobody removed the `factory` label (the label that gives an issue to the factory). The mark is wrong.

**Idea**
- The factory reads only the open issues with the label. A merged PR closes its issue, so the issue goes out of this list, and the factory thinks that the label is gone.
- We let the factory update the mark only while the task still works or waits for a person. After the PR is ready, the mark keeps the value that it had at that time. A one-time database correction repairs the tasks that are already wrong.

**What the agent will do**
1. Add a list of the task states that update the mark in `packages/shared/src/states.ts`, so that the code and the tests use one list.
2. Change the label check in `apps/factory/src/db/store.ts` to update only the tasks in these states.
3. Add a database migration in `apps/factory/migrations/` that removes the wrong mark from the finished tasks.
4. Add tests in `apps/factory/test/store.test.ts` and `apps/factory/test/store-pg.test.ts`.
5. Write in `docs/DECISIONS.md` for which states the factory updates the mark.

**Result**
- Before: each merged task shows "label removed". After: a finished task shows the mark only if a person removed the label while the task worked.
- An active task still shows "label removed" after a person removes the label.

**No change**
- The GitHub requests of the poller, the dashboard, and the status labels of the issues.

**Risks and assumptions**
- The migration cannot know if a person removed the label of a finished task in the past. It clears the mark of all finished tasks.
- A task that failed or stopped shows the mark when a person closes its issue, because a closed issue is not in the list. This is acceptable: the issue left the factory.
- "Finished" means the states PR ready, PR closed, merged, and cancelled, as the issue proposes.

## Goal

The "label removed" mark tells only that a person removed the `factory` label during an active task. It does not tell that the issue is closed.

## Current behavior

- `GitHub.listLabeledIssues()` (`apps/factory/src/github/github.ts`) reads only the open issues with the `factory` label (`state: 'open'`).
- `Poller.pollRepo()` (`apps/factory/src/poller.ts`) gives the issue numbers to `Store.syncLabelPresence(repo, numbers)`.
- `syncLabelPresence()` (`apps/factory/src/db/store.ts`) sets `label_present = (issue_number = any($2))` for all tasks of the repository, in all states.
- A merged PR with `Fixes #N` closes the issue. The issue is not in the list, so the task gets `label_present = false`. The board (`BoardView.vue`) shows "label removed" for this task.

## Required behavior

- `syncLabelPresence()` changes `label_present` only for the tasks in these states: `queued`, `spec_running`, `spec_review`, `coding`, `reviewing`, `needs_spec_change`, `stopped`, `failed`.
- For the tasks in `pr_ready`, `pr_closed`, `merged`, and `cancelled`, `label_present` keeps its last value.
- A migration sets `label_present = true` for the existing tasks in `pr_ready`, `pr_closed`, `merged`, and `cancelled`.

```mermaid
flowchart LR
  P[Poller: open issues with the label] --> S{Task state is in the label-tracked list?}
  S -- yes --> U[label_present = issue is in the list]
  S -- no --> K[label_present keeps its value]
```

## Requirements

- R1: `packages/shared/src/states.ts` exports `LABEL_TRACKED_STATES: readonly TaskState[]` with exactly `queued`, `spec_running`, `spec_review`, `coding`, `reviewing`, `needs_spec_change`, `stopped`, `failed`.
- R2: `syncLabelPresence()` updates only the rows of the repository with `state = any(<LABEL_TRACKED_STATES>)`. It sends the states as a query parameter, not as text in the SQL.
- R3: A task in `merged` (or `pr_ready`, `pr_closed`, `cancelled`) with `label_present = true` keeps `label_present = true` when its issue is not in the list.
- R4: A task in an active state (R1) gets `label_present = false` when its issue is not in the list, and `label_present = true` again when the issue is in the list.
- R5: `syncLabelPresence()` still sends the `tasks` change message only when it changed a row (T5 and T6 in `store.test.ts` stay green).
- R6: A new migration `apps/factory/migrations/0013_label_present_finished.sql` sets `label_present = true` for the tasks with `state in ('pr_ready', 'pr_closed', 'merged', 'cancelled')` and `label_present = false`.
- R7: `docs/DECISIONS.md`, section "Tasks and issues", tells that the factory updates the mark only in the states of R1, and why: a merged PR closes the issue, and the poller reads only open issues.

## Design

- `states.ts`: add `LABEL_TRACKED_STATES` next to `STOPPABLE_STATES`. Write it as an explicit list, not as a filter of `final`: `pr_ready` is not final, but it must not update the mark.
- `store.ts`, `syncLabelPresence()`:
  ```sql
  update tasks set label_present = (issue_number = any($2)), updated_at = now()
  where repo = $1 and state = any($3) and label_present <> (issue_number = any($2))
  ```
  with `$3 = LABEL_TRACKED_STATES` (a text array). The signature and the caller in `poller.ts` do not change.
- Migration `0013_label_present_finished.sql`, in the format of the other files (a comment line with the reason, then `-- Up Migration`):
  ```sql
  update tasks set label_present = true
  where label_present = false and state in ('pr_ready', 'pr_closed', 'merged', 'cancelled');
  ```
  The migration uses fixed state names, because a migration must not change when the code changes.
- `docs/DECISIONS.md`: extend the "label removed" item of "Tasks and issues".

## Tests

- T1 (R2, `store.test.ts`): with the fake pool, `syncLabelPresence('a/a', [1])` sends one query. Its values are `['a/a', [1], LABEL_TRACKED_STATES]`, and its text contains `state = any($3)`.
- T2 (R3, `store-pg.test.ts`): create a task, set its state to `merged` with `setTaskState`, call `syncLabelPresence(REPO, [])`. `label_present` stays `true`. Repeat for `pr_ready`.
- T3 (R4, `store-pg.test.ts`): create a task in `coding`. `syncLabelPresence(REPO, [])` sets `label_present = false`. `syncLabelPresence(REPO, [number])` sets it to `true` again.
- T4 (R1, `store.test.ts` or a states test): `LABEL_TRACKED_STATES` equals the list of R1.
- T5 (R6, `store-pg.test.ts`): the helper runs all migrations before the tests, so the test reads the SQL of `0013_label_present_finished.sql` with `readFileSync` and runs it with `db.pool.query`. Before the run, set a `merged` task and a `coding` task to `label_present = false`. After the run, the `merged` task has `true` and the `coding` task has `false`.
- The existing T5 and T6 in `store.test.ts` stay green (R5).

## Out of scope

- A change of the dashboard. It still shows the mark when `labelPresent` is false.
- The read of the `unlabeled` issue events from GitHub. It needs more GitHub requests.
- The final behavior when a person removes the label (stop the task or not). It stays an open question in `docs/DECISIONS.md`.
