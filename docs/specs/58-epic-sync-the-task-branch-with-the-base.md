## Summary

The PRs of the factory get merge conflicts with the default branch when several tasks run at the same time. A usual task never merges the base branch. The factory does not see that a PR has a conflict. A review "resolve the conflicts" sometimes goes to the spec step.
The solution: before each push, the factory merges `origin/<base>` into the task branch. It never rebases. A clean merge needs no agent: the factory makes the merge commit and runs the check. A conflict starts a conflict round of the code step. The poller marks a PR in `pr_ready` that has a conflict. The dashboard shows a badge and a **Resolve conflicts** button, or the round starts automatically (`prConflict: auto`). A PR round on a PR with a conflict does the sync before the triage. The prompts tell that a merge conflict is never `spec`.
Order of the stories:
1. `triage-conflict-rules`: prompt rules only. No dependency.
2. `pr-conflict-mark`: the poller reads `mergeable_state`, and the dashboard shows the badge. No dependency.
3. `push-sync-clean`: the sync before each push, with a clean merge and the check. A conflict still pushes as now.
4. `push-sync-conflict`: the conflict round and `maxConflictRounds`. Needs 3.
5. `pr-conflict-round`: `prConflict`, the button, `auto`, and the PR comment. Needs 2 and 4.
6. `pr-round-sync`: the sync before the triage of a PR round. Needs 2 and 4, and runs after 5 because both change `workflows.ts`.
Stories 1, 2 and 3 can run at the same time.

```mermaid
graph TD
  A[triage-conflict-rules]
  B[pr-conflict-mark]
  C[push-sync-clean]
  D[push-sync-conflict]
  E[pr-conflict-round]
  F[pr-round-sync]
  C --> D
  B --> E
  D --> E
  B --> F
  D --> F
  E --> F
```

## 1. triage-conflict-rules: a merge conflict is never `spec`

Goal: the triage and the code step stop mixing a merge conflict with a spec problem (part C of the issue, the prompt part).

Changes:
- `apps/factory/prompts/role/triage.md`: write the kind `spec` again with no word "conflict" (for example "the remark contradicts a requirement of the spec"). Add a rule: a remark about a merge conflict with the base branch is never `spec`. It is `code`, or `no_change` when the PR has no conflict.
- `apps/factory/prompts/role/code.md`, the `hasPrReview` part: the same rule. To resolve a merge conflict, run `git merge origin/<base>` and never rebase.
- Update the prompt snapshots in the tests, if any.

Acceptance:
- The triage prompt has no "conflict" in the definition of `spec`, and it has the rule about merge conflicts.
- The code prompt for `hasPrReview` has the same rule.
- `pnpm test` passes.

## 2. pr-conflict-mark: the poller marks a PR with a conflict, and the dashboard shows a badge

Goal: the factory knows that a PR in `pr_ready` cannot merge, and a person sees it (part B, the detection part).

Changes:
- `GitHub.pullRequestEnd()` (or a new method) in `apps/factory/src/github/github.ts` returns `mergeable` and `mergeable_state`. Change the simulated PR in `src/github/simulated-pr.ts` so that a test can set a conflict.
- A migration in `src/db/migrations.ts` adds a conflict mark to the task (for example `pr_conflict boolean`, with the base branch name if needed). Add the store functions to set and clear it.
- The poller (`src/poller.ts`, `prEvent()`): for each PR in `pr_ready`, `dirty` sets the mark, another known state clears it, and `mergeable: null` keeps the last value. The poller does not signal the workflow for the mark in this story.
- The DTO (`src/http/dto.ts`) and the change hub send the mark to the dashboard.
- Dashboard: a "Conflict with <base>" badge on the board card (`LaneCard.vue` / `BoardView.vue`) and on `TaskView.vue`.
- Tests: `dirty` sets the mark, a clean state removes it, `mergeable: null` keeps the last value. A DTO test.

Acceptance:
- A PR in `pr_ready` with `mergeable_state: dirty` gets the mark, and the board card and the task page show "Conflict with <base>".
- The mark goes away when the PR is clean again. `mergeable: null` does not change it.
- No workflow behavior changes. `pnpm test` passes.

## 3. push-sync-clean: merge the base branch before each push of a usual task

Goal: a usual task merges `origin/<base>` before each push when the merge has no conflict (part A with no conflict round).

Changes:
- `GitMirror` (`src/git/mirror.ts`): a method that compares the task branch with `origin/<base>`. It returns "no new commits", "clean" with a merge commit with two parents (made with `git merge-tree --write-tree`, as in `squashCommit()`), or "conflict" with the file list. It moves only the task branch ref, and never rebases or force-pushes.
- A new activity (for example `syncTaskBranch` in `src/temporal/pull-request.ts` or a new file `src/temporal/sync.ts`) that does the sync for each repository of the task (`with` repositories too). After a clean merge, it runs `pipeline.check` on the merge commit in a container with no agent (prepare, then check), with `runCheck()` from `src/temporal/check.ts`. With no check in the pipeline, it skips the check.
- `taskWorkflow()` (`src/temporal/workflows.ts`): a new Temporal patch (for example `task-push-sync`, as `EPIC_FINAL_SYNC_PATCH`). Behind the patch, after review and QA have no blocking finding and before `publishPr()`, run the sync. Do this for the first PR and for each PR round. Only a usual task: not a story (`input.story`), and not the epic final PR.
  - No new commits, or clean merge with a passed check: push.
  - Clean merge with a failed check: a usual fix round of the code step with the check findings (as the `gate` findings now, limited by `maxFixRounds`), then check, review, QA, and the sync again.
  - Conflict: push as now and write a note. The next story adds the conflict round.
- The task page shows the result in the step note: "the base branch has no new commits", "merged with no conflict", or "conflict in <files>".
- Docs: `docs/PIPELINE.md` new section "Sync with the base branch". `docs/DECISIONS.md` new decision with the date: sync before each push with `git merge`. `docs/ALTERNATIVES.md`: rebase, sync before the code step only, and a code run for each sync (the reasons are in the issue).
- Tests: no new commits means no merge commit. A clean merge makes a merge commit with two parents, the check runs, and the push has the merge commit. A clean merge with a failed check gives a fix round. Replay of a history from before the patch has no sync. A story of an epic has no sync.

Acceptance:
- A usual task merges the base branch before each push when there is no conflict. A clean merge needs no agent run, and the check runs on the merge commit.
- No rebase and no `--force` push for the sync.
- Stories and the epic final PR work as now. Old histories replay.
- The docs are updated. `pnpm test` passes.

## 4. push-sync-conflict: a conflict round before the push, limited by `maxConflictRounds`

Goal: a sync with a conflict starts a conflict round of the code step (part A, the conflict part).

Changes:
- New pipeline setting `maxConflictRounds` (integer 0 to 5) in `apps/factory/src/pipeline/schema.ts`, at the top level and in `pipelineLimits`. Default `2` in `apps/factory/factory.defaults.yaml` (not in the code). Do not change `LEGACY_PIPELINE` in `packages/shared/src/pipeline.ts`.
- `taskWorkflow()`: when the sync of story `push-sync-clean` reports a conflict in a repository, start a conflict round. The code step gets the instruction to run `git merge origin/<base>`, resolve each conflict, keep the behavior of the spec and of the base branch, and run the check. Use one shared text with the `mergeConflict` instruction of a story (move it to a function). Then check, review, QA, and the sync again before the push.
- After `maxConflictRounds` rounds, the task goes to `failed` with a clear error. **Retry** gives one more round (as the story merge now).
- The epic story logic (`epic.maxConflictRounds`) stays as it is.
- Docs: `docs/PIPELINE.md`: `maxConflictRounds` in the top level table and in the `pipelineLimits` table, and the conflict round in "Sync with the base branch".
- Tests: a conflict gives a conflict round with the merge instruction, then review and QA, then the push. At `maxConflictRounds`: `failed`, and **Retry** gives one more round.

Acceptance:
- A conflict at the sync starts a conflict round of the code step, limited by `maxConflictRounds`.
- A PR that the factory opens or updates has no conflict with the base branch at the time of the push.
- Stories of an epic work as now. `pnpm test` passes.

## 5. pr-conflict-round: `prConflict` setting, "Resolve conflicts" button, and `auto`

Goal: a PR that gets a conflict while it waits in `pr_ready` can be synced with one click or with no person (part B, the action part).

Changes:
- New pipeline setting `prConflict`: `button` | `auto`, default `button` in `factory.defaults.yaml`, schema in `src/pipeline/schema.ts`. `docs/PIPELINE.md` top level table.
- A new workflow signal (for example `resolveConflictSignal`) and a command in `src/commands/task-commands.ts` with an HTTP route. The route is allowed only for a task in `pr_ready` with the conflict mark of story `pr-conflict-mark`.
- The poller signals the workflow when the mark is set and `prConflict` is `auto` (or the workflow reads the mark in `followPr()`). Choose one way and tell why in `docs/DECISIONS.md`.
- In `followPr()` / `taskWorkflow()`: the round does the sync of stories 3 and 4 (sync, conflict round if necessary, check, review, QA, push). It does not run the triage or the spec step, and it does not change `prRound` (`maxPrRounds`). It uses `maxConflictRounds`. Use a Temporal patch for the new signal path.
- After the push, write one comment on the PR: the base commit that the factory merged and the files with conflicts.
- Dashboard `TaskView.vue`: a **Resolve conflicts** button when the mark is set and `prConflict` is `button`.
- `docs/DECISIONS.md`: add the button and `auto` to the decision.
- Tests: `button`: no round before the signal. `auto`: the round starts with no signal. The round does not change `prRound`. The PR comment is written.

Acceptance:
- With `prConflict: button` (default), the task page has a **Resolve conflicts** button that starts the round. With `prConflict: auto`, the round starts with no person.
- The round does not count as a PR round. `pnpm test` passes.

## 6. pr-round-sync: the sync before the triage of a PR round

Goal: a review "resolve the conflicts" never starts the spec step (part C, the workflow part).

Changes:
- `taskWorkflow()`: when a PR round starts and the task has the conflict mark (story `pr-conflict-mark`), run the sync (stories 3 and 4) before the triage, behind a Temporal patch.
- `src/temporal/pr-review.ts`: write the sync result in `/work/in/pr-review.json` (for example `"sync": {"result": "merged" | "no_new_commits" | "conflict", "files": [...]}`).
- `apps/factory/prompts/role/triage.md`: when the sync result shows that the conflict is resolved, a remark that only asks to resolve conflicts gets `no_change`.
- `docs/PIPELINE.md`: the change of "PR rounds". `docs/ALTERNATIVES.md`: "a conflict kind in the triage only" with the reason. `docs/DECISIONS.md`: the route of a conflict review.
- Tests: a PR round on a PR with a conflict runs the sync before the triage, and the route is not `spec` for a remark about conflicts (simulated triage). A PR round with no mark works as now.

Acceptance:
- A review "resolve the conflicts" never starts the spec step.
- The triage input has the sync result.
- `pnpm test` passes.
