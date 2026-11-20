## Summary

No test replays a recorded Temporal history of `taskWorkflow` or `epicWorkflow`. A change that breaks the determinism of a running task shows only after a deploy, when the task stops with a nondeterminism error.
The solution: a script records the histories of fixed scenarios with fake activities into `apps/factory/test/histories/`, and `test/replay.test.ts` replays all files with `Worker.runReplayHistories()` on the current workflow code.
Story 1 adds the full chain (record harness, script, replay test, docs) with one task scenario. Stories 2 and 3 then add the other scenarios and run at the same time:
story 2 adds the task scenarios (failure, problem, PR triage, translation, cancel), story 3 adds the epic scenario.
Each scenario is one file in `apps/factory/test/replay/scenarios/`, and the script finds the files itself, so stories 2 and 3 do not change common files.

## Story 1: `replay-harness` — record script, replay test, and the happy path of a task

Goal: one command records the histories, and `pnpm --filter factory test` replays them.

Changes:
- `apps/factory/test/replay/harness.ts`: a record harness. It starts `TestWorkflowEnvironment.createTimeSkipping()`, a `Worker` with `workflowsPath` of `src/temporal/workflows.ts` and fake activities (as in `test/workflow.test.ts`), runs one scenario, and returns `handle.fetchHistory()`. A scenario gives the workflow (`taskWorkflow` or `epicWorkflow`), the input, the activity behaviors, and a drive function that sends signals and waits for states.
- `apps/factory/test/replay/scenarios/task-happy-path.ts`: spec, spec review with a comment and "Request changes", revision, manual approval, code, review, PR, merge.
- `apps/factory/scripts/record-histories.ts` and `"record-histories"` in `apps/factory/package.json`. The script loads each file in `test/replay/scenarios/` (or only the names given as arguments), records it, and writes `test/histories/<scenario>.<short commit>.json` with `historyToJSON()`. It does not delete or change files of other commits.
- `apps/factory/test/replay.test.ts`: reads each `*.json` in `test/histories/` with `historyFromJSON()` and calls `Worker.runReplayHistories()` with the current `workflowsPath`. Each file is a separate test case, and the error names the file. The test fails on a `DeterminismViolationError` and on each other replay error. It fails when the directory is empty.
- The recorded `test/histories/task-happy-path.<commit>.json`.
- `docs/ARCHITECTURE.md`: a section on the replay test: when to record (after each change of the workflow code that adds a `patched()` or a new scenario), keep the old files, and a change of the workflow code must pass the replay test.

Acceptance:
- `pnpm --filter factory record-histories` writes `task-happy-path.<commit>.json`.
- `pnpm --filter factory test` runs `replay.test.ts`, and it passes.
- A by-hand change of the order of two activities in `taskWorkflow` with no `patched()` makes the replay test fail. The PR text tells the result.
- `pnpm --filter factory typecheck` passes.

## Story 2: `replay-task-scenarios` — task scenarios for failure, problem, PR triage, translation, and cancel

Goal: histories for each task scenario of the issue, and the patches `spec-translation` and `pr-triage` have histories that go through their new branch.

Changes: new files in `apps/factory/test/replay/scenarios/` with the harness of story 1, and their recorded histories:
- `task-fail-retry`: a step fails, the task waits, "stop" during a running step, then "retry", and the task ends.
- `task-spec-problem`: the code step reports a spec problem, `resolveProblem` with `change_spec`, new approval, code again; and `continue` with an instruction.
- `task-pr-triage`: a PR review after the PR, triage routes to `code` in one round and to `spec` in the next round, then merge (`pr-triage` patch).
- `task-spec-translation`: a spec review with the translation of the version (`spec-translation` patch).
- `task-cancel`: "cancel" during a running step.

Acceptance:
- Each scenario has a JSON file in `test/histories/`, and `replay.test.ts` passes.
- The histories of `task-pr-triage` and `task-spec-translation` contain the patch markers of `pr-triage` and `spec-translation`.
- `record-histories` records all scenarios again with one command.

## Story 3: `replay-epic-scenario` — epic scenario with final sync

Goal: a history of `epicWorkflow` that goes through the `epic-final-sync` patch.

Changes:
- If the epic needs other fake activities (plan, story runs, `syncEpic`, final PR), add them to the harness as an option or in a separate file `apps/factory/test/replay/epic-harness.ts`. Use `test/epic-workflow.test.ts` as the example.
- `apps/factory/test/replay/scenarios/epic-final-sync.ts`: split with `autoSplit`, plan approval, two stories, an `epicAction` (for example `skip` or `retry_sync`), final sync, final PR, merge.
- If the stories run as child workflows, record and save the child histories too, so that `taskWorkflow` of a story also replays.
- The recorded histories.

Acceptance:
- `test/histories/` has the epic history, and it contains the `epic-final-sync` patch marker.
- `replay.test.ts` passes.

```mermaid
graph TD
  A[replay-harness] --> B[replay-task-scenarios]
  A --> C[replay-epic-scenario]
```
