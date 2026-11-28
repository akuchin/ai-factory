## Summary

The factory has three different syncs with a base branch: one for a usual task (mirror merge and a check-only run), none for a story of an epic, and the GitHub merges API for the epic branch. The story and the epic sync have no check, the final PR of an epic has no conflict round, and the task sync has extra check-only runs, extra fetches, two passes, a fragile "my merge commit" test, and six old Temporal patches.

The idea: one sync operation in the mirror (merge `origin/<base>`, check-only run, push with a lease) for a task, a story, and the epic branch.

Order of the stories:
1. `sync-core`: make the task sync correct and simple. Remove the six patches and their old histories, add `checkedTip`, one pass in `sync.ts`, one fetch, a check once in a PR round, accept "Update branch" of a person, a correct time limit.
2. `epic-sync`: use this sync for a story (base is the epic branch) and for the epic branch (base is the default branch), and add the conflict round of the final PR of an epic.

The stories run one after the other: the second story uses the sync of the first. One code run cannot do all of the work and check it, and the task sync is the high-risk part that must be checked first.

```mermaid
graph TD
  sync-core["sync-core: one correct task sync"] --> epic-sync["epic-sync: story, epic branch, final PR"]
```

## Story 1: sync-core — one correct sync for a usual task

Goal: the sync of a usual task is correct, has no extra runs, and has no old Temporal patches. Its API can take any base branch, so that story 2 can use it for a story and for the epic branch.

Changes:
- Remove the patches `task-push-sync`, `task-push-conflict`, `pr-conflict-round`, `pr-round-sync`, `empty-conflict-round`, `epic-final-sync` (constants in `workflow/options.ts`, `patched()` calls in `workflow/task.ts`, `workflow/follow-pr.ts`, `workflow/epic.ts`) and the code paths for histories with no marker. Keep the current behavior of the patched path. Add no new `patched()`.
- Remove the recorded histories in `test/histories/` with these patches (`epic-final-sync*`, `task-pr-round-sync*`, and each other file that contains a removed patch marker). Record a new history of a usual task with the sync.
- `checkedTip`: the result of a code run gives the tip of the task branch. The workflow gives the sync the last checked tip. Base in branch and tip is `checkedTip` → `up_to_date`; base in branch and tip is not `checkedTip` → check; base not in branch → merge. Remove the check of the message text and `checkedMerges` in `syncWithBase()`. A retry of the activity after `update-ref` still gives a check.
- One pass in `sync.ts`: make the merge commits of all repositories once; if no conflict, move all refs with a compare-and-swap on the old tip.
- One fetch for each activity: give the base SHA of the sync to the check-only run and to the push.
- Check once in a PR round: give `roundSync.merges` (or its checked tip) to the inner loop. Passed check → next sync is `up_to_date`. Failed check → fix round with the findings of `roundSync` at once.
- "Update branch" of a person: before the sync and the push, fetch the remote task branch. If the new commits over `pushedSha` are only merge commits whose second parent is in `origin/<base>`, move the mirror branch to the remote tip. Other commits stop the task as now.
- `syncActivity()` in `workflow/runtime.ts`: the time limit is the prepare and check limits plus a margin, not `maxSeconds`.
- Documents: `docs/DECISIONS.md` (`checkedTip`, "Update branch", the exception to "The old files stay" in "Replay test with recorded histories": deploy needs no running `taskWorkflow` or `epicWorkflow`), `docs/PIPELINE.md` "Sync with the base branch" (remove "fix the branch in the mirror by hand").

Acceptance criteria:
- A PR round with the conflict mark, a clean merge, and the route `reply` runs the check-only run one time. With a failed check, the fix round starts with no second check-only run.
- A remote branch with a merge of `origin/<base>` from "Update branch" does not stop the task, and the push contains it. A remote commit of another kind stops the task.
- `syncWithBase()` does not compare the message text. The test of `ec95a50` stays green. A retry of the sync activity after `update-ref` runs the check.
- `sync.ts` runs `merge-tree` one time for each repository.
- No `patched()` call and no constant for the six patches. Old histories removed; the new task history passes the replay test.
- Gate tests and `no-comments.test.ts` pass.

## Story 2: epic-sync — the same sync for a story, the epic branch, and the final PR

Goal: a story and the epic branch use the sync of story 1, with the check after the merge, and the final PR of an epic gets a conflict round.

Changes:
- Story: run `syncPass()` for a story with the epic branch as base, before `mergeStoryBranch()`. The squash into the epic branch has the checked tree. The merge conflict in `publishStep()` stays only for a race with another story.
- `syncEpic()` in `temporal/epic.ts`: replace the GitHub merges API with the mirror sync of `sync.ts` (base is the default branch): check-only run, dry run for all repositories (`with` too), list of conflict files. A failed check or a conflict puts the epic in `epic_blocked`; the blocked note names the conflict files or gives the check findings (the sync story gets them too).
- Final PR: a conflict signal (poller with `prConflict: auto`, or **Resolve conflicts**) runs the epic sync from `runFinalPr()`. A clean merge pushes, and the PR waits in `pr_ready` again. A conflict gives `epic_blocked` with "Retry sync" and "Resolve by agent". `TaskCommands.resolveConflicts()` accepts an epic in `pr_ready`.
- One meaning for `maxConflictRounds` and `epic.maxConflictRounds` (or one setting). Update `docs/PIPELINE.md` and `factory.defaults.yaml` if a setting changes.
- Record new histories: a story with the sync, the epic sync.
- Documents: `docs/DECISIONS.md` (one sync for a task, a story, and an epic; check after the epic sync; conflict round of the final PR; conflict round settings), `docs/PIPELINE.md` (remove "A story of an epic and the final PR of an epic have no sync"), `docs/ALTERNATIVES.md` (the GitHub merges API for the epic sync, with the reason).

Acceptance criteria:
- A story syncs with the epic branch before its merge, and the check runs on the merge commit. Test with two parallel stories that change the same area with no text conflict.
- `syncEpic()` uses the mirror. A failed check after the merge puts the epic in `epic_blocked`. A conflict in a `with` repository merges no repository. The blocked note names the conflict files.
- Final PR with a conflict: **Resolve conflicts** and `prConflict: auto` run the epic sync; a clean merge pushes and the PR is in `pr_ready` again.
- New histories of a story sync and of the epic sync pass the replay test.
- Gate tests and `no-comments.test.ts` pass.
