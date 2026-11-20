## Summary

**Problem**
- Before a push, the factory merges the base branch into the task branch. On a merge conflict, it pushes the branch as it is, so the PR has a conflict with the base branch.

**Idea**
- On a conflict, the factory starts one more run of the coding agent with a fixed instruction: merge the base branch, resolve each conflict, keep the behavior of the spec and of the base branch. Then check, review, QA, and the merge run again before the push. A new limit stops the task after some such runs.

**What the agent will do**
1. Add a setting "maximum number of conflict rounds" (0 to 5, default 2) to `apps/factory/src/pipeline/schema.ts`, the shared pipeline types, and `apps/factory/factory.defaults.yaml`.
2. Change the task workflow in `apps/factory/src/temporal/workflows.ts`: a conflict starts a conflict run of the agent, and at the limit the task goes to `failed`; use one merge instruction text for epic stories and usual tasks.
3. Update `docs/PIPELINE.md` and `docs/DECISIONS.md`, and add tests in `apps/factory/test/`.

**Result**
- Before: conflict → the PR opens or updates with a conflict. After: conflict → the agent resolves it, review checks it, the PR has no conflict; at the limit → `failed`, and **Retry** gives one more run.

**No change**
- Epic stories and the final epic PR keep their own merge logic. The PR conflict badge and a "Resolve conflicts" button are other stories.

**Risks and assumptions**
- The conflict count starts again at each push cycle (first PR, each PR round) and does not use the fix rounds. Old tasks use the value 2.
- A task that runs at the deploy replays its old history with the old behavior (a new workflow version marker).
- This changes the decision "Sync with the base branch before each push" in `docs/DECISIONS.md`: a conflict no longer pushes as before.

## Goal

A sync with a conflict before the push of a usual task starts a conflict round of the code step, limited by `maxConflictRounds`. A PR that the factory opens or updates has no conflict with the base branch at the time of the push.

## Current behavior

- Story `push-sync-clean` added `syncTaskBranch()` (`apps/factory/src/temporal/sync.ts`) and its call in the inner loop of `taskWorkflow()` (`apps/factory/src/temporal/workflows.ts`), guarded by the patch `task-push-sync`. The result is `up_to_date`, `merged`, or `conflict`.
- On `conflict`, the workflow breaks out of the inner loop and pushes the branch as it is. The note of `pr_ready` tells the conflict (test "a conflict pushes as now, and the note tells the conflict").
- A story of an epic has the `mergeConflict` instruction (an inline text in `taskWorkflow()`) and the limit `pipeline.epic.maxConflictRounds` with the counter `conflictRounds`.
- The pipeline has no top-level `maxConflictRounds`. `PipelineLimits` has only `epic.maxConflictRounds`.

## Required behavior

- When `syncBranch()` returns `conflict` for a usual task, and the new patch is on, the workflow does not push. It starts a conflict round: the next code run gets the merge instruction with the conflict note. Then the gate of the factory findings, review, QA, and the sync run again before the push.
- Before a conflict round, if the count of conflict rounds of this push cycle is at `pipeline.maxConflictRounds`, the task goes to `failed` (step `sync`) with an error that tells the conflict, the limit, and that **Retry** gives one more conflict round. After **Retry**, one more conflict round runs.
- A history from before the new patch keeps the old behavior: a conflict pushes as before.

## Requirements

- R1. `Settings` in `apps/factory/src/pipeline/schema.ts` has `maxConflictRounds: z.number().int().min(0).max(5)`. A value out of this range in `.ai-factory/pipeline.yaml` gives a `PipelineError`.
- R2. `PipelineLimits` has the top-level key `maxConflictRounds: roundCap`. A merged pipeline value above the limit gives the usual limit error. `epic.maxConflictRounds` stays in `PipelineLimits`.
- R3. `apps/factory/factory.defaults.yaml` has `maxConflictRounds: 2` in `pipeline` and `maxConflictRounds: null` in `pipelineLimits`. The code has no default value. `LEGACY_PIPELINE` does not change.
- R4. `Pipeline` in `packages/shared/src/pipeline.ts` has the optional field `maxConflictRounds`. `ResolvedPipeline` has `maxConflictRounds: number`. `resolvePipeline()` uses `p.maxConflictRounds`, else `LEGACY_PIPELINE.epic.maxConflictRounds`. `buildPipeline()` in `apps/factory/src/pipeline/load.ts` copies the merged value.
- R5. In a usual task with the new patch, a sync with the result `conflict` gives one more code run. Its instruction contains the sync note (the repositories, the bases, and the files) and the merge instruction. The push does not occur before this code run.
- R6. The merge instruction tells the agent to run `git merge origin/<base>` (the base is in the prompt), resolve each conflict, keep the behavior of the spec and of the base branch, run the check, and commit the merge. One function in `workflows.ts` gives this text for the usual task and for the story. The story text keeps the reference to the merged stories of the epic.
- R7. After the conflict round, the factory findings gate, review, QA, and the sync run again, in this sequence, before the push. A sync result `merged` or `up_to_date` then pushes as now.
- R8. A conflict round does not increment `rt.round` and does not count against `maxFixRounds`. The code run gets no findings from the sync.
- R9. The count of conflict rounds starts at 0 at each push cycle: at the first PR, at each PR round, and after a spec change.
- R10. When the count is at `pipeline.maxConflictRounds` and the sync has a conflict, the task goes to `failed` with the step `sync`. The error tells the number of conflict rounds, the sync note, and `"Retry" gives one more conflict round.` After **Retry**, exactly one more conflict round runs. With `maxConflictRounds: 0`, the first conflict fails the task.
- R11. A story of an epic and the epic workflow do not change: they keep `pipeline.epic.maxConflictRounds`, their counter, and their merge into the epic branch.
- R12. A new Temporal patch `task-push-conflict` guards R5 to R10. With no patch (an old history), a conflict pushes as before.
- R13. `docs/PIPELINE.md` has `maxConflictRounds` in the top-level table and in the `pipelineLimits` table, and "Sync with the base branch" tells the conflict round, the limit, and **Retry**. `docs/DECISIONS.md` updates the decision "Sync with the base branch before each push" for the conflict round.
- R14. `pnpm test` passes.

## Design

```mermaid
flowchart TD
  C[code run] --> G{factory findings?}
  G -- yes --> F[fix round] --> C
  G -- no --> RQ[review and QA]
  RQ -- blocking --> F
  RQ -- none --> S[sync with base]
  S -- up to date or merged and check passed --> P[push]
  S -- merged and check failed --> F
  S -- conflict --> L{conflict rounds at limit?}
  L -- yes --> X[failed, wait for Retry] --> K
  L -- no --> K[conflict round: merge instruction] --> C
```

Pipeline:
- `schema.ts`: add `maxConflictRounds` to `Settings` (next to `maxPrRounds`) and to `PipelineLimits` (top level, next to `maxPrRounds`). `overLimits()` compares by path, so it needs no change.
- `factory.defaults.yaml`: `maxConflictRounds: 2` after `maxPrRounds` in `pipeline`, with a short comment that tells that it is for a usual task and that `epic.maxConflictRounds` is for a story. `maxConflictRounds: null` in `pipelineLimits`.
- `packages/shared/src/pipeline.ts`: add the optional field to `Pipeline`, add `'maxConflictRounds'` to the `Omit` list of `ResolvedPipeline`, and resolve it as in R4.
- `load.ts`: `maxConflictRounds: m.maxConflictRounds`.

Workflow (`taskWorkflow()`):
- Add `const PUSH_CONFLICT_PATCH = 'task-push-conflict';` next to `PUSH_SYNC_PATCH`.
- Add a pure function, for example `mergeBaseText(reason: string, keep: string)`: `${reason} First merge the base branch into the task branch with "git merge origin/<base>" (the base is in the prompt) and resolve each conflict. Keep the behavior of the spec and of ${keep}. Run the check and commit the merge.` The story uses it with its reason and `the merged stories`. The usual task uses it with `The task branch has a conflict with the base branch: <sync note>` and `the base branch`.
- In the inner loop, next to `findings`, add `let syncConflicts = 0;`. The inner loop starts again for each push cycle, so R9 needs no other reset.
- After `const synced = await syncBranch(pipeline);`:
  ```ts
  if (synced.result === 'conflict' && patched(PUSH_CONFLICT_PATCH)) {
    if (syncConflicts >= pipeline.maxConflictRounds) {
      await setState('failed', 'sync', { error: `... after ${syncConflicts} conflict rounds: ${synced.note} "Retry" gives one more conflict round.` });
      await waitRetry();
    }
    syncConflicts++;
    mergeConflict = mergeBaseText(...);
    findings = [];
    continue;
  }
  ```
  The existing `if (!synced.check || synced.check.passed) break;` stays after this block, so an old history still pushes on a conflict.
- `mergeConflict` is already cleared after each code run that is not `blocked`. A `blocked` code run keeps it for the next run, as for a story.
- The task page already shows the sync note in the step `sync`. The conflict round shows as a usual code run.
- A task with `with` repositories: the sync note names each repository with a conflict and its base, so the agent knows where to merge. The dry pass of the sync merges no repository on a conflict, so the next sync merges the clean repositories.

## Tests

In `apps/factory/test/workflow.test.ts`, group "sync with the base branch before the push":
- Replace "a conflict pushes as now": the first sync gives `conflict`, the second gives `merged`. Expect two code runs, the second code run instruction contains the conflict note and `git merge origin/`, the events after the second code run are review, QA, sync, then `pr`, and `rt.round` (result `rounds`) is 0.
- At the limit: `maxConflictRounds: 1`, the sync gives `conflict` two times, then `merged`. Expect the state `failed` with the step `sync` and an error with `"Retry" gives one more conflict round`. After the `retry` signal, one more code run, then the push.
- `maxConflictRounds: 0`: the first conflict gives `failed` with no conflict code run.
- The count starts again in a PR round: one conflict before the first PR with `maxConflictRounds: 1`, then a PR round with one conflict: no `failed`.
- A story with a merge conflict keeps the existing instruction behavior (the existing story tests pass, and the instruction still contains `git merge origin/<base>`).
- Replay: a new fixture `apps/factory/test/fixtures/task-before-push-conflict.history.json`, recorded with the code before this change, where the sync gives `conflict` and the task goes to `pr_ready` and merges. It replays with no error. The fixture `task-before-push-sync.history.json` still replays.

Pipeline tests (`apps/factory/test/pipeline.test.ts`, `resolve-pipeline.test.ts`, `config-defaults.test.ts`):
- The default is 2. `maxConflictRounds: 4` in `pipeline.yaml` gives 4. `6` gives a `PipelineError`.
- A `pipelineLimits.maxConflictRounds: 1` and a pipeline value 2 give the limit error.
- `resolvePipeline()` with no `maxConflictRounds` gives `LEGACY_PIPELINE.epic.maxConflictRounds`.

## Out of scope

- The conflict mark of a PR in `pr_ready`, the **Resolve conflicts** button, and `prConflict` (story `pr-conflict-round`).
- The sync before the triage of a PR round (story `pr-round-sync`).
- The triage and code prompt rules about conflicts (story `triage-conflict-rules`, merged).
- A comment on the PR about the merge.
- Changes to the epic logic, `epic.maxConflictRounds`, and `syncEpic()`.
