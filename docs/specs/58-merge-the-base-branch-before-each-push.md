## Summary

**Problem**
- A usual task never takes the new commits of the default branch. When another PR merges during the task, the PR of the task opens with a merge conflict, or it is old when a person reviews it.

**Idea**
- Before each push, the factory merges the newest default branch into the task branch itself, in its local Git copy, with no agent. A merge with no conflict gets a normal merge commit (no rebase, no force push). Then the factory runs the project check on the merged code in a container with no agent. A failed check goes to the coding agent as a usual fix round.

**What the agent will do**
1. Add a method to the local Git copy of the factory (`apps/factory/src/git/mirror.ts`) that merges the base branch into the task branch and tells "no new commits", "merged", or "conflict".
2. Add a check-only run (prepare, then check, no agent) in `apps/factory/src/temporal/agent-step.ts` and `apps/factory/src/agent/container-agent.ts`, so that the merge commit is checked as a code run is.
3. Add a new activity in a new file `apps/factory/src/temporal/sync.ts` that does the sync for each repository of the task and then the check.
4. Call it in `apps/factory/src/temporal/workflows.ts` after review and QA pass and before the push, behind a new replay guard, only for usual tasks.
5. Update `docs/PIPELINE.md`, `docs/DECISIONS.md`, and `docs/ALTERNATIVES.md`, and add tests.

**Result**
- Before: the PR of a usual task has the base of the task start; a merged PR of another task gives a conflict. After: each push has the newest default branch merged in, and the task page tells "the base branch has no new commits", "merged with no conflict", or "conflict in <files>".

**No change**
- Stories of an epic and the final PR of an epic. The triage, the poller, and the dashboard badges. A conflict still pushes as now (the next story of the epic adds the conflict round). No new setting.

**Risks and assumptions**
- The sync runs only when review and QA have no blocking finding; a draft PR at the round limit is pushed with no sync.
- A failed check after the merge uses the same fix round limit as the other check failures.
- The check-only run takes a runner slot and the time of a prepare and a check before each push.

## Goal

A usual task merges `origin/<base>` into its task branch before each push when the merge has no conflict. The factory does a clean merge with no agent and runs `pipeline.check` on the merge commit. This is part A of epic #58 with no conflict round.

## Current behavior

- `taskWorkflow()` (`apps/factory/src/temporal/workflows.ts`) runs code, check, review, and QA. When no blocking finding remains, it calls `publishPr()` → `openPullRequest()` (`apps/factory/src/temporal/pull-request.ts`). The push takes the task branch of the mirror as it is. The branch never takes new commits of the default branch.
- Only an epic syncs: `syncEpic()` in `apps/factory/src/temporal/epic.ts` (GitHub merge API), and the `mergeConflict` instruction for a story.
- `GitMirror.squashCommit()` (`apps/factory/src/git/mirror.ts`) already does a three-way merge with `git merge-tree --write-tree` and `git commit-tree` in the bare mirror, and parses the conflict file list from exit code 1.
- The check runs only in `executeInWorkspace()` (`apps/factory/src/temporal/agent-step.ts`) after a successful agent run. The repository setup (`setup.sh`) and the prepare script run inside `ContainerAgent.run()` (`apps/factory/src/agent/container-agent.ts`).
- Replay guards: `patched(TRIAGE_PATCH)`, `patched(EPIC_FINAL_SYNC_PATCH)`.

## Required behavior

Before each push of a usual task (the first PR and each PR round), after the inner loop has no blocking finding:

1. For each repository of the task that has a task branch (the main repository and each `with` repository), the factory fetches the base and compares the task branch with `origin/<base>`:
   - The base tip is an ancestor of the task branch: "no new commits". No change.
   - The merge has no conflict: the factory writes a merge commit with two parents (first: the old task tip, second: the base tip) and moves the task branch ref of the mirror to it, with a compare-and-swap on the old tip.
   - The merge has a conflict: no change to the branch. The result has the file list.
2. When at least one repository got a merge commit and no repository has a conflict, and the pipeline has a check: the factory runs a check-only run on the new tips: setup, prepare, check, no agent, no commit. With no check in the pipeline, it skips this run and writes a log line.
3. The workflow then:
   - No new commits, or merged and the check passed (or no check): push as now. The push contains the merge commit.
   - Merged and the check failed: a usual fix round of the code step with the check findings, limited by `maxFixRounds` as the `gate` findings now. Then check, review, QA, and the sync again. At the limit: `failed` with the same text as a failed check; **Retry** gives one more round.
   - Conflict in a repository: push as now (with no merge in any repository), and the note tells the conflict. The other repositories are not merged in this case, so the PRs stay consistent.
4. The task page shows the result in the note of the step `sync` and in the note of `pr_ready`: "the base branch has no new commits", "merged <base> with no conflict", or "conflict with <base> in <files>". For a task with `with` repositories, the note names each repository with a change.
5. A story (`input.story` is set) and the epic workflow have no sync. They work as now.
6. A workflow history from before this change replays with no sync and no nondeterminism error. A push that the new code reaches for the first time after the deploy has the sync.

## Requirements

- R1. `GitMirror.syncWithBase(repo, { baseRef, branch, message, author })` returns `{ result: 'up_to_date' }`, `{ result: 'merged', sha }`, or `{ result: 'conflict', files }`. It never rebases, and it moves only `refs/heads/<branch>`.
- R2. With a clean merge, the new commit has exactly two parents: the old task tip first, the base tip second. Its tree is the tree of `git merge-tree --write-tree`. Its author and committer are the git author of the repository.
- R3. A second call after a successful merge (an activity retry) returns `merged` with the same sha, not `up_to_date`: the tip is a merge commit of the factory whose second parent is the current base tip. So a retry does not skip the check.
- R4. With a conflict, the branch ref does not move, and `files` has the conflicted paths (the same parse as `squashCommit()`).
- R5. The sync activity handles the main repository and each `with` repository with a task branch. A conflict in one repository means that no repository is merged in this sync.
- R6. After a clean merge, the check-only run runs setup, prepare, and `pipeline.check` on the new tips in one workspace, with no agent process and no `finish.sh`. A failed prepare is a failed check with the prepare error as a blocking finding.
- R7. With no `pipeline.check`, the sync does not start a container.
- R8. A failed check after the merge gives a code fix round with the check findings, counted in `rt.round` and limited by `maxFixRounds`. After the fix, the workflow runs check, review, QA, and the sync again before the push.
- R9. The sync is behind a new patch `task-push-sync` in `taskWorkflow()`. It runs only when `input.story` is not set.
- R10. The push uses the existing `--force-with-lease` and `pushed_sha` logic. The sync adds no `--force` push.
- R11. The step note and the `pr_ready` note show one of the three results of requirement 4 of "Required behavior".
- R12. `docs/PIPELINE.md` has a new section "Sync with the base branch". `docs/DECISIONS.md` has a new dated decision. `docs/ALTERNATIVES.md` has the three rejected approaches.
- R13. `pnpm test` passes.

## Design

```mermaid
flowchart TD
  A[code, check, review, QA] -->|blocking findings| A
  A -->|no blocking finding| P{patched task-push-sync and not a story}
  P -->|no| PUSH[publishPr]
  P -->|yes| S[syncTaskBranch]
  S -->|no new commits| PUSH
  S -->|conflict| N[note: conflict in files] --> PUSH
  S -->|merged| C{pipeline.check?}
  C -->|no| PUSH
  C -->|passed| PUSH
  C -->|failed| F[fix round with check findings] --> A
```

### Mirror (`apps/factory/src/git/mirror.ts`)

New method `syncWithBase()` inside `this.serial(repo, ...)`:

1. `base = rev-parse --verify <baseRef>`, `tip = rev-parse refs/heads/<branch>`.
2. If `merge-base --is-ancestor base tip`: if `tip` has two parents and its second parent is `base` and its message is the factory merge message, return `merged` with `tip` (R3). Else return `up_to_date`.
3. `merge-tree --write-tree --name-only tip base`. Exit code 1: return `conflict` with the files (move the parse of `squashCommit()` to a small shared helper).
4. `commit-tree <tree> -p tip -p base -F -` with the author env, as in `squashCommit()`. Message: `Merge <base> into <branch>`.
5. `update-ref refs/heads/<branch> <sha> <tip>`.

### Sync activity (`apps/factory/src/temporal/sync.ts`)

`syncTaskBranch(deps, { taskId })`, registered in `activities.ts`, with a long timeout and a heartbeat as the agent steps (it can run the check):

1. Load the task and the repositories as `openPullRequest()` does (main branch `task.branch`, `with` branches from `store.listTaskRepos()`). With `github.write` off or no branch: return `up_to_date` with no work.
2. For each repository: `baseOf()` (fetch), then `mirror.syncWithBase()` with `originRef(baseBranch)`. First a dry pass (`merge-tree` only) in all repositories; only when no repository has a conflict, write the merge commits. This gives R5.
3. If any repository is `merged` and the resolved pipeline has a check: call the check-only run (below) and return its `CheckResult`.
4. Return `{ result: 'up_to_date' | 'merged' | 'conflict', note, check: { passed, findings } | null }`.

### Check-only run

- `ContainerAgent` gets a mode with no agent: it runs `setup.sh`, the secrets, and `runPrepare()`, and then returns before `runAgentProcess()` and `finish.sh`. The repository input comes from `prepareRepository()`, so the workspace has the new tips of the mirror.
- `agent-step.ts` gets `runCheckOnly()` that reuses `withRunnerSlot()`, `executeInWorkspace()` with the check, and the run records, so the dashboard shows a run of the step `sync` with its log. The prepare script gets `FACTORY_STEP=sync`. `docs/PIPELINE.md` lists this value in the prepare section.

### Workflow (`apps/factory/src/temporal/workflows.ts`)

- New constant `PUSH_SYNC_PATCH = 'task-push-sync'` next to `EPIC_FINAL_SYNC_PATCH`.
- In the inner loop of `taskWorkflow()`, at `if (blocking.length === 0) break;`: when `!input.story && patched(PUSH_SYNC_PATCH)`, set the step `sync`, call `syncTaskBranch`. If the check failed: handle it as the `gate` findings (round limit → `failed` + `waitRetry()`, else `findings = check findings; rt.round++; continue`). Else keep the note and break.
- `publishPr()` gets the sync note and puts it in front of the `pr_ready` note.
- The sync is in the inner loop, so it runs for the first PR and for each PR round (the PR round goes back to the inner loop).

### Docs

- `docs/PIPELINE.md`: new section "Sync with the base branch" (when it runs, the three results, the check-only run, the fix round, stories and the epic PR excluded), and `sync` in the list of `FACTORY_STEP`.
- `docs/DECISIONS.md`: a decision dated 2026-11-20: a usual task syncs with `git merge` before each push; a clean merge has no agent run; the check runs on the merge commit.
- `docs/ALTERNATIVES.md`: a rebase (it rewrites the commits of an open PR, makes review threads outdated, and needs `--force`, against `pushed_sha` and `--force-with-lease`); a sync before the code step only (the base changes during fix rounds and the review); a code run for each sync (an agent run costs money and time, and the factory can do a clean merge itself).

## Tests

- `test/mirror.test.ts`:
  - The base has no new commits: `up_to_date`, the branch ref does not move, no new commit.
  - A clean merge: `merged`, the new tip has two parents (old tip, base tip), the tree has the files of both sides, the ref moved.
  - A second call after a merge returns `merged` with the same sha.
  - A conflict: `conflict` with the file list, the ref does not move.
- A sync activity test (new `test/sync.test.ts` with a fake runner): a clean merge runs the check once on the merge commit; no check in the pipeline starts no container; a conflict in a `with` repository merges no repository.
- `test/workflow.test.ts` with mocked activities:
  - A clean merge and a passed check: `openPullRequest` is called after `syncTaskBranch`, and the note has "merged".
  - A clean merge and a failed check: a code run with the check findings, then review, QA, and the sync again, then the push.
  - The failed check at `maxFixRounds`: `failed`, and **Retry** gives one more round.
  - A conflict: the push happens, and the note has "conflict in".
  - A story (`input.story` set): no `syncTaskBranch` call.
  - A PR round: the sync runs again before the push.
- Replay: a history fixture recorded with the workflow code before this change (a task to `pr_ready`) replays with `Worker.runReplayHistory` with no error.
- `test/container-agent.test.ts`: the no-agent mode runs setup and prepare and does not start the agent process or `finish.sh`.

## Out of scope

- The conflict round of the code step and `maxConflictRounds` (story `push-sync-conflict`).
- The `mergeable_state` poll, the badge, the **Resolve conflicts** button, and `prConflict` (stories `pr-conflict-mark`, `pr-conflict-round`).
- The sync before the triage of a PR round (story `pr-round-sync`).
- The rules of the triage and the code prompts (story `triage-conflict-rules`).
- Stories of an epic and the epic final PR.
