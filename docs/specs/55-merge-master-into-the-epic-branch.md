## Summary

**Problem**
- The epic branch of the replay test work and the default branch `master` both changed the decision log `docs/DECISIONS.md` at the same place. Git cannot merge them alone, so the epic cannot go to `master`.

**Idea**
- We merge `master` into the task branch. Only one file has a conflict, and in it each side only adds a new section at the end. We keep the sections of both sides, so no decision is lost. All other files merge with no conflict.

**What the agent will do**
1. Merge `origin/master` into the task branch with `git merge origin/master`.
2. Resolve the conflict in `docs/DECISIONS.md`: keep the section "Replay test with recorded histories" of the epic, and after it the sections "Route modules" and "TaskCommands" of `master`.
3. Run the check of the project and make sure that it passes.

**Result**
- Before: the epic branch has a merge conflict with `master`. After: the task branch contains `master`, and the check passes.

**No change**
- No code, test, recorded history, or setting changes outside the merge. The workflow code does not change on either side, so the recorded histories stay valid.

**Risks and assumptions**
- The new setting of `master` (story specs stay out of the repository by default) changes only activities, not the workflow steps, so the replay test still passes on the old histories.
- If the check fails because of the merge, the agent makes the smallest fix that keeps the behavior of both sides.

## Goal

The task branch `factory/55-sync-1` contains `origin/master` and has no merge conflict, so the epic #55 can merge into `master` later.

## Current behavior

- The merge base is `111bbbe`. `master` has two new commits: `119df26` (route modules and the `TaskCommands` service) and `0ca2a23` (the setting `epic.commitStorySpecs`).
- `git merge origin/master` gives one conflict, in `docs/DECISIONS.md`, near line 1980. The epic side adds the section "### Replay test with recorded histories". The `master` side adds "### Route modules" and "### TaskCommands".
- `docs/ARCHITECTURE.md` merges automatically.
- `master` changes `apps/factory/src/temporal/task.ts`, `pull-request.ts`, and `deps.ts`. These are activity code. `apps/factory/src/temporal/workflows.ts` does not change on `master`.

## Required behavior

The task branch has a merge commit with `origin/master` as a parent. The decision log has all three sections. The project check passes.

## Requirements

- R1. `git merge-base --is-ancestor origin/master HEAD` succeeds on the task branch.
- R2. `docs/DECISIONS.md` has no conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`).
- R3. `docs/DECISIONS.md` contains the sections "Replay test with recorded histories", "Route modules", and "TaskCommands", each one time, with the text of its side unchanged. The epic section comes first, then the two sections of `master` in their `master` order.
- R4. Except for the conflict resolution, the merge result is the automatic result of Git: `git diff HEAD^2 HEAD` shows only the changes of the epic, and `git diff HEAD^1 HEAD` shows only the changes of `master`.
- R5. The project check passes (`pnpm check` or the check that `README.md` and `prepare.sh` use), including `apps/factory/test/replay.test.ts` with all recorded histories.

## Design

- Run `git merge origin/master`.
- Edit `docs/DECISIONS.md`: remove the markers and keep both blocks. Put one empty line between the sections.
- Make the merge commit with the default merge message of Git.
- Run the check. The test helper `apps/factory/test/helpers/defaults.ts` reads the defaults, so the new field `commitStorySpecs` comes into the test pipelines with no change. If the type check or a test fails, fix only the cause that the merge made, and record the fix in the notes.

## Tests

- No new test. The existing tests, the replay test, and the type check run in the project check.
- Check R1 to R3 with `git merge-base` and `grep` on `docs/DECISIONS.md`.

## Out of scope

- A new recorded history for the code of `master`. The workflow code did not change.
- Any change of the replay harness, the scenarios, or the route modules.
- Other stories of the epic.
