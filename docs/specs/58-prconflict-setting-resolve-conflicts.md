## Summary

**Problem**
- A waiting PR of the factory can get a merge conflict when other PRs merge. The dashboard shows a badge, but a person must write a review only to get the conflict resolved.

**Idea**
- The factory already merges the default branch before a push and sends a conflict to the coding agent. We let it run only this part (merge, conflict fix if necessary, check, review, push) while the PR waits. A person starts it with a **Resolve conflicts** button, or, in a new "automatic" mode, the factory starts it when its GitHub poll loop sees the conflict. It does not count as a review round.

**What the agent will do**
1. Add the setting "button or automatic" (default: button) to `apps/factory/src/pipeline/schema.ts`, the shared pipeline types, and `apps/factory/factory.defaults.yaml`.
2. Add a "resolve conflicts" signal and the round to `apps/factory/src/temporal/workflows.ts`, behind a new replay guard, so that old tasks replay as before.
3. Add a command and a route (`apps/factory/src/commands/task-commands.ts`, `apps/factory/src/http/routes/tasks.ts`), and make the poller (`apps/factory/src/poller.ts`) send the signal when a conflict appears.
4. After the push, write one PR comment with the merged base commit and the conflict files, and show the button in `apps/dashboard/src/views/TaskView.vue`.
5. Update `docs/PIPELINE.md` and `docs/DECISIONS.md`, and add tests.

**Result**
- Before: the PR stays in conflict until a person writes a review. After: one click (or no person) merges the default branch, resolves the conflict, pushes, and comments.

**No change**
- The badge, the review rounds and their triage, the spec step, and the epics. The sync before a review round is the next story.

**Risks and assumptions**
- The poller always signals a new conflict, and the workflow ignores it in the button mode. Only usual tasks get the round. An old task acts as in the button mode.
- After the push, the mark is cleared. If GitHub still reports a conflict, the next poll sets it again (one more round in the automatic mode). This extends the decision "PR conflict mark": the poller now sends a signal.

## Goal

A usual task in `pr_ready` whose PR has a conflict with the base branch can be synced with one click (`prConflict: button`) or with no person (`prConflict: auto`). The round reuses the sync and the conflict round of stories `push-sync-clean` and `push-sync-conflict`. It is not a PR round.

## Current behavior

- The poller sets `tasks.pr_conflict_base` for a PR in `pr_ready` with `mergeable_state: dirty` (`markConflict()`, `nextConflictBase()` in `apps/factory/src/poller.ts`). It sends no signal to the workflow.
- `followPr()` in `apps/factory/src/temporal/workflows.ts` waits only for a PR event: `merged`, `closed`, `review`, `reopened`.
- The inner loop of `taskWorkflow()` runs code, the factory findings, review and QA, then `syncBranch()`. On a conflict it gives a conflict round (`mergeBaseText()`, `pipeline.maxConflictRounds`, patch `task-push-conflict`). On a clean merge it runs the check and pushes with `publishPr()`.
- A new push cycle comes only from a "Request changes" review: `nextPrRound()` increments `rt.prRound` and checks `maxPrRounds`.
- `TaskView.vue` shows the badge "Conflict with <base>" but no action. `SyncTaskResult` (`apps/factory/src/temporal/sync.ts`) has only `result`, `note`, and `check`.

## Required behavior

```mermaid
flowchart TD
  W[pr_ready, waits in followPr] -->|review / merged / closed| P[as now]
  W -->|resolveConflict signal, accepted| S[sync with the base branch]
  S -->|no new commits| N[no push, note]
  S -->|merged| C[check on the merge commit]
  S -->|conflict| R[conflict round of the code step]
  R --> G[factory findings, review, QA]
  G --> S
  C -->|fails| F[fix round of the code step]
  F --> G
  C -->|passes or no check| U[push, PR comment, clear the mark]
  N --> W
  U --> W
```

- `button` mode: the round starts only after a person clicks **Resolve conflicts**.
- `auto` mode: the round starts when the poller sees the conflict.
- The round runs no triage and no spec step. It does not change `rt.prRound` and does not check `maxPrRounds`. It uses `maxConflictRounds` and `maxFixRounds` as a usual push cycle.
- After the push, the PR gets one comment: the base commit that the factory merged and the files that had conflicts.

## Requirements

- R1. `prConflict` is a top-level pipeline setting with the values `button` and `auto`. The schema in `apps/factory/src/pipeline/schema.ts` accepts only these values. The default `button` is in `pipeline` of `apps/factory/factory.defaults.yaml`. No default value is written in the code.
- R2. The shared type `Pipeline` has `prConflict?: 'button' | 'auto'`. `loadPipeline` sends the value. `resolvePipeline()` keeps it as it is (it can be undefined for a task from before). The workflow and the dashboard treat each value other than `auto` as `button`. `LEGACY_PIPELINE` does not change.
- R3. `prConflict` is not in `pipelineLimits`.
- R4. A new signal `resolveConflictSignal = defineSignal<[{ source: 'person' | 'poller' }]>('resolveConflict')` is exported from `workflows.ts`. The handler records the request only when `rt.current.state` is `pr_ready`. Otherwise it ignores the signal.
- R5. `followPr()` returns a new result `{ conflict: true }` when a request is recorded and one of these is true: the source is `person`, or the source is `poller` and `pipeline.prConflict` is `auto`. A `poller` request in the `button` mode is dropped, and the task continues to wait. A PR event that is already recorded (`merged`, `closed`, `review`) wins over a conflict request. `followPr()` clears an old request each time it starts to wait.
- R6. The new path is guarded by a new Temporal patch `pr-conflict-round`. A history with no marker never takes the conflict result. Only a usual task (not `input.story`) takes it.
- R7. On `{ conflict: true }`, `taskWorkflow()` starts a new push cycle with no spec stage, no triage, and no PR review in the code input. `rt.prRound` does not change and `nextPrRound()` is not called. `rt.round` starts at 0, and the conflict counter starts at 0.
- R8. The first step of this cycle is `syncBranch()`, not a code run:
  - `up_to_date`: no push and no PR comment. The task goes back to `pr_ready` with the sync note.
  - `merged` with a check that passes, or with no check: push with `publishPr()`.
  - `merged` with a check that fails: a fix round of the code step with the check findings, as after a usual sync.
  - `conflict`: a conflict round with `mergeBaseText()`, limited by `maxConflictRounds`. At the limit the task goes to `failed` with the step `sync`, and **Retry** gives one more round.
  - After each code run of the cycle, the factory findings, review, QA, and the sync run again before the push, as in the usual inner loop.
- R9. After the push of the cycle, the factory writes one comment on the PR of each repository that it pushed. The comment tells the short SHA and the name of the base commit that the task branch now contains, and the files that had conflicts in this cycle, or "no conflicts" for a clean merge. A failed comment is logged and does not fail the task.
- R10. After the push of the cycle, the factory sets `tasks.pr_conflict_base` to null. Then the task goes to `pr_ready` again with the note of the push.
- R11. The poller sends `resolveConflictSignal` with `source: 'poller'` to the workflow of the task when `nextConflictBase()` gives a mark and one of these is true: the saved mark was null, or the poller did not send the signal for this task since its start. When the mark goes to null, the poller forgets the task. A missing workflow (`WorkflowNotFoundError`) is not an error. A failed signal is logged and does not stop the review check of the same PR.
- R12. `createTaskCommands()` has `resolveConflicts(task)`. It returns a `conflict` error unless the task kind is `task`, the state is `pr_ready`, and `task.prConflictBase` is not null. Otherwise it sends `resolveConflictSignal` with `source: 'person'`.
- R13. `POST /api/tasks/:id/resolve-conflicts` calls `resolveConflicts`. It has the same access rule as `/api/tasks/:id/retry`. A `conflict` error gives HTTP 409.
- R14. `TaskView.vue` shows a **Resolve conflicts** button when the task kind is `task`, the state is `pr_ready`, `task.prConflictBase` is not null, and `task.pipeline?.prConflict` is not `auto`. The button calls the new route through `apps/dashboard/src/api.ts`.
- R15. `docs/PIPELINE.md` has `prConflict` in the table of the top level and in the full example, and a paragraph in "Sync with the base branch" about the round of a waiting PR. "PR rounds" tells that this round is not a PR round.
- R16. `docs/DECISIONS.md` has a new decision "Conflict round of a waiting PR" with the date and the reasons: the button and `auto`, the poller signal with the decision in the workflow, the round that starts with the sync, no change of `prRound`, the clear of the mark after the push, and the patch.

## Design

### Pipeline setting

- `schema.ts`: `prConflict: z.enum(['button', 'auto'])` in the top-level schema, next to `maxConflictRounds`. The layer schema accepts it as optional, as the other top-level keys.
- `factory.defaults.yaml`: `prConflict: button` after `maxConflictRounds`, with a short comment that tells the two values.
- `packages/shared/src/pipeline.ts`: optional field with a comment "A task from before has no value". Add it to the keys that `ResolvedPipeline` takes from `Pipeline`, but keep it optional. `apps/factory/src/pipeline/load.ts` copies it.

### Workflow

- `createRuntime()`: a new field `rt.conflictRequest: 'person' | 'poller' | null` and the handler of R4.
- `followPr()`: the wait condition is `rt.prEvent !== null || accepted()`, where `accepted()` applies R5. After the wait, a PR event goes first. A conflict request then checks `patched(PR_CONFLICT_ROUND_PATCH)` (outside the wait condition, because `patched()` must not run in a condition). The return type gets `| { conflict: true }`.
- `taskWorkflow()`: in the loop after `followPr()`, on `'conflict' in next`, set `needSpec = false`, `reviewPending = false`, a new flag `syncFirst = true`, and continue the outer loop. In the inner loop, when `syncFirst` is set, clear it and go to the sync block with no code run. Move the sync block to a local function, so that the start and the usual path share it. The epic story path (`input.story`) never gets the flag.
- Keep the conflict files of the first sync of the cycle and the base data of the last sync. After `publishPr()` of a cycle that started from a conflict request, call a new activity `finishConflictRound({ taskId, bases, conflictFiles })`.

### Sync data

- `SyncTaskResult` gets `repos: { repo: string; baseBranch: string; baseSha: string; conflictFiles: string[] }[]`. `sync.ts` fills `baseSha` from the `rev-parse` of the base ref and `conflictFiles` from the dry pass. The workflow does not read the base SHA by itself, so a replay stays deterministic.

### Activity `finishConflictRound`

- In `apps/factory/src/temporal/pull-request.ts`, registered in the activities. It writes the comment of R9 with `github.comment()` for each repository with an open PR, then calls `store.setPrConflict(taskId, null)`. With `github.write: false` or a simulated PR, it only logs the comment text and clears the mark.

### Poller

- `markConflict()` returns the next mark. `prEvent()` calls a new private `requestConflictRound(pr)` when R11 applies. The poller keeps a `Set<number>` of the signaled tasks, as `noWorkflow`.
- The decision about the mode is in the workflow, because the workflow has the resolved pipeline of the task and the poller does not.

### Commands, route, dashboard

- `task-commands.ts`: `resolveConflicts(task)` as `retry`. `http/routes/tasks.ts`: the route of R13 with `withTask('approve', …)`.
- `api.ts` of the dashboard: `resolveConflicts(id)`. `TaskView.vue`: the button next to **Retry**, with the same `busy` handling as `act()`.

## Tests

- `test/pipeline.test.ts` / `test/resolve-pipeline.test.ts`: the schema accepts `button` and `auto` and rejects another value; the defaults give `button`; a pipeline with no value resolves with no value.
- `test/workflow.test.ts`:
  - `button`: a task in `pr_ready` with a `poller` signal runs no sync and no code run. After a `person` signal, the sync runs.
  - `auto`: a `poller` signal starts the round with no person.
  - A clean merge in the round: no code run, the push, then `finishConflictRound`, then `pr_ready`. `prRound` stays 0, and the spec and the triage do not run.
  - A conflict in the round: a code run with the merge instruction, review and QA, then the push. At `maxConflictRounds`: `failed` with step `sync`.
  - `up_to_date`: no push and no comment, the task goes back to `pr_ready`.
  - A signal outside `pr_ready` is ignored. A story ignores the signal.
- `test/replay.test.ts`: the recorded histories replay with no error.
- `test/pull-request.test.ts`: the comment tells the base SHA and the files with conflicts, a clean merge tells "no conflicts", and the mark is cleared.
- `test/poller.test.ts`: a new mark sends one signal; the same mark on the next poll sends no signal; a new poller instance sends the signal again for a saved mark; a cleared mark and a new mark send a new signal; a missing workflow is not an error.
- `test/task-commands.test.ts`: the command rejects a task outside `pr_ready`, with no mark, or of kind `epic` or `story`, and sends `source: 'person'` otherwise. `test/http.test.ts`: the route gives 409 for a rejected command.
- `test/sync.test.ts`: `repos` has the base SHA and the conflict files.
- `pnpm test` passes.

## Out of scope

- The sync before the triage of a PR round, and the sync result in `/work/in/pr-review.json` (story `pr-round-sync`).
- The PRs of the `with` repositories get no mark (story `pr-conflict-mark`). The round still syncs and pushes all repositories of the task.
- A story of an epic and the final PR of an epic.
- A rebase or a push with `--force`.
