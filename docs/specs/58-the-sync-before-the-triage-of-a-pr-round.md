## Summary

**Problem**
- A reviewer writes "resolve the conflicts" on a factory PR. The step that sorts the review remarks (the triage) does not know if the branch merges, so it can send the remark to the spec step. The factory then writes a new spec version for no reason.

**Idea**
- The factory already knows when a waiting PR has a conflict, and it can merge the base branch into the task branch by itself. When a review comes for a PR with a known conflict, the factory first does this merge, and only then starts the triage.
- The triage gets the result of the merge. If the merge was clean, the remark needs no code change: the factory pushes the merge and answers the reviewer. If the merge has a conflict, the remark goes to the code step with the instruction to resolve the conflict. It never goes to the spec step.

**What the agent will do**
1. Change the PR round in `apps/factory/src/temporal/workflows.ts`: for a PR with the conflict mark, run the merge with the base branch before the triage. A new replay guard keeps the old tasks as they are.
2. Save the merge result with the PR round (a new database column) and put it in the triage input file, in `apps/factory/src/temporal/pr-review.ts` and `apps/factory/src/db/`.
3. Add a rule to the fixed triage text in `apps/factory/prompts/contract/triage.md`: use the merge result for a remark about conflicts.
4. Push the clean merge also when the review needs only replies, and give the conflict instruction to the first code run of the round.
5. Update `docs/PIPELINE.md`, `docs/DECISIONS.md`, and `docs/ALTERNATIVES.md`, and add tests.

**Result**
- Before: "resolve the conflicts" can start a new spec version, and a reply can tell "no conflict" while GitHub still shows the conflict. After: the remark never goes to the spec step, and after the round the PR has no conflict with the base branch.

**No change**
- A PR round for a PR with no conflict mark works as now. The "Resolve conflicts" button, the poller, the epic stories, and the final PR of an epic do not change.

**Risks and assumptions**
- The new rule goes to the fixed triage text, not to the default role text that the issue names: a project can replace the role text, and then the rule would be lost.
- The merge before the triage runs only when the factory has the conflict mark. A conflict that the poller did not see yet uses the check of the triage itself, as now.
- A clean merge with a "reply only" review now causes a push. Before this change, such a round never pushed.

## Goal

A review that asks to resolve a merge conflict never starts the spec step. The triage input has the result of the sync with the base branch (part C of epic #58).

## Current behavior

- `taskWorkflow()` (`apps/factory/src/temporal/workflows.ts`): after a "Request changes" review, `followPr()` returns `reviewIds`. The workflow calls `nextPrRound()`, `startPrRound()` (`src/temporal/pr-review.ts`), then `triagePrRound()`. The route is `reply`, `code`, or `spec`.
- The poller saves the conflict mark in `tasks.pr_conflict_base` (story `pr-conflict-mark`). `startPrRound()` does not read it.
- The sync (`syncTaskBranch()` in `src/temporal/sync.ts`, called by `syncBranch()` in the workflow) runs only before a push and at the start of the conflict round of a waiting PR (`syncFirst`).
- `/work/in/pr-review.json` comes from `store.prReviewInput()`: only `reviews` and `comments`.
- `prompts/contract/triage.md` tells the agent to run `git merge-tree --write-tree HEAD origin/<default>` for a remark about a merge conflict: exit code 1 gives `code`, exit code 0 gives `no_change`.
- Route `reply` calls `answerPrRound()`: no push.

## Required behavior

- At the start of a PR round, if the task has the conflict mark, the factory runs the sync before the triage. The task page shows the step `sync` with its note, as for the sync before a push.
- The factory saves the sync result with the PR round. `pr-review.json` has a field `sync` for this round.
- The triage uses `sync` for a remark that asks to resolve a merge conflict: `conflict` gives `code`, `merged` or `no_new_commits` gives `no_change`. It is never `spec`.
- Route `code` or `spec` after a sync with `conflict`: the first code run of the round gets the merge conflict instruction (`mergeBaseText()`), the same text as a conflict round before a push.
- Route `reply` after a sync with `merged`: the factory does not stop at the replies. It runs the push cycle that starts with the sync (as the conflict round of a waiting PR), and the push of the PR round posts the replies. A failed check of the merge gives a fix round, as now.
- Route `reply` after `no_new_commits` or with no sync: as now.
- No conflict mark: no sync before the triage, and no `sync` field.

```mermaid
flowchart TD
  R[Request changes review] --> S[startPrRound]
  S --> M{conflict mark and patch?}
  M -- no --> T[triage]
  M -- yes --> Y[sync with base branch]
  Y --> V[save sync result with the round]
  V --> T
  T --> RT{route}
  RT -- spec or code --> C[code run, with conflict instruction if sync = conflict]
  RT -- reply and sync = merged --> P[push cycle that starts with the sync, replies with the push]
  RT -- reply, other --> A[answerPrRound, no push]
```

## Requirements

- R1. When a PR round starts and the task has the conflict mark (`pr_conflict_base` is not null), `taskWorkflow()` runs `syncBranch()` after `startPrRound()` and before `triagePrRound()`. This is behind a new Temporal patch `PR_ROUND_SYNC_PATCH = 'pr-round-sync'`.
- R2. A task with no conflict mark, a story of an epic, and a workflow history from before the patch run no sync before the triage.
- R3. `startPrRound()` returns `conflictMark: boolean`. The workflow reads the mark only from this result.
- R4. A new activity saves the sync result in a new nullable `jsonb` column `sync` of `pr_rounds` (a new migration in `src/db/migrations.ts`). `store.prReviewInput()` returns `sync` when the column is not null.
- R5. The format of `sync` in `pr-review.json`: `{"result": "merged" | "no_new_commits" | "conflict", "note": "...", "check": "passed" | "failed" | "none", "repos": [{"repo": "o/r", "baseBranch": "main", "files": ["a.ts"]}]}`. `up_to_date` of `SyncTaskResult` becomes `no_new_commits`. `files` is the list of conflict files.
- R6. `prompts/contract/triage.md`: when `pr-review.json` has `sync`, the agent uses it for a remark that asks to resolve a merge conflict, and does not run `git merge-tree`. `conflict` gives `code`. `merged` or `no_new_commits` gives `no_change`, and the reply tells that the branch merges into the base branch with no conflict. With no `sync`, the current `git merge-tree` rule stays.
- R7. After a sync with `conflict` and the route `code` or `spec`, the first code run of the round gets the instruction of `mergeBaseText()` with the note of the sync. The sync before the push and `maxConflictRounds` work as now.
- R8. After a sync with `merged` and the route `reply`, the workflow does not call `answerPrRound()`. It starts the push cycle with the sync first (`syncFirst`), with no spec step and no code run before the sync. `publishPr()` with the current `prRound` pushes and answers the reviews. The cycle posts no comment of a conflict round (`finishConflictRound()`), because the comment of the PR round covers it.
- R9. After a sync with `no_new_commits` and the route `reply`, the workflow calls `answerPrRound()` as now.
- R10. A PR round with a sync before the triage counts against `maxPrRounds` once, as a usual PR round. The sync conflicts before the triage do not count against `maxConflictRounds`.
- R11. `docs/PIPELINE.md` ("PR rounds" and "Sync with the base branch") tells the sync before the triage, the `sync` field, and the push after a `reply` route with a clean merge. `docs/DECISIONS.md` has the route of a conflict review. `docs/ALTERNATIVES.md` has "a conflict kind in the triage only", rejected: the triage cannot know the result of the merge and the check, and a reply with no push leaves the conflict on GitHub.
- R12. `pnpm test` passes.

## Design

- `workflows.ts`:
  - Add `PR_ROUND_SYNC_PATCH`. In the PR round loop of `taskWorkflow()`, after `startPrRound()`: if `!input.story && started.conflictMark && patched(PR_ROUND_SYNC_PATCH)`, call `syncBranch(pipeline)`, then the new activity `savePrRoundSync({ taskId, prRound, sync })`. Keep the value as `roundSync`.
  - `triagePrRound()` does not change. The override `spec` still skips the triage, but the sync runs before it, and R7 applies.
  - After the loop: `roundSync?.result === 'conflict'` sets `mergeConflict = mergeBaseText(...)`. For route `reply` with `roundSync?.result === 'merged'`, leave the inner loop as the `conflict` route does (`needSpec = false`, `syncFirst = true`), and add a flag (for example `pushReplies`) so that the cycle skips `finishConflictRound()` and uses `publishPr()` with the current `prRound`.
  - `syncBranch()` is safe to run twice: `GitMirror.syncWithBase()` returns `merged` again for a tip that is the merge commit of the same base.
- `pr-review.ts`: `startPrRound()` returns `conflictMark: task.prConflictBase !== null`. Add `savePrRoundSync()` that maps `SyncTaskResult` to the format of R5 and calls a new `store.setPrRoundSync()`. Register it in the activities.
- `domain/pr.ts`: add `sync?: PrRoundSync` to `PrReviewInput`.
- `db/`: migration for `pr_rounds.sync jsonb`; `setPrRoundSync()`; `prReviewInput()` reads it.
- `prompts/contract/triage.md`: the rule of R6, next to the current merge conflict rule. Update the prompt snapshot.
- Simulated agent: the simulated triage can read `sync` so that a test with a remark "resolve the conflicts" gives `no_change` or `code`.

## Tests

- `test/workflow.test.ts`: a PR round on a task with the conflict mark runs the sync before the triage (order of the activity calls), and saves the sync result.
- `test/workflow.test.ts`: sync `conflict`, simulated triage with a remark "resolve the conflicts": the route is `code`, the first code run has the merge instruction, and no spec step runs.
- `test/workflow.test.ts`: sync `merged`, route `reply`: a push occurs, `answerPrRound()` is not called, and no conflict round comment is posted.
- `test/workflow.test.ts`: a PR round with no mark runs no sync and works as now.
- `test/pr-review.test.ts` or a store test: `prReviewInput()` returns `sync` in the format of R5; no `sync` when the column is null.
- `test/prompts.test.ts`: the triage contract has the rule of R6 (snapshot).
- `test/replay.test.ts`: a recorded history of a PR round from before the patch replays with no sync.

## Out of scope

- The sync before a push, the conflict round of a waiting PR, and the "Resolve conflicts" button (merged stories).
- The poller and the conflict mark.
- Stories of an epic and the final PR of an epic.
- A sync before the triage for a PR with no conflict mark.
