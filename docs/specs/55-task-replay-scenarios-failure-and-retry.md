## Summary

**Problem**
- The replay test has only one recorded task history: the normal path from spec to merge. A workflow change that breaks a task during a failure, a stop, a spec problem, a PR review, or a cancel is not found before the deploy.

**Idea**
- The test kit from the first story runs a scripted task on a local test server with fake agent steps, saves its history, and the replay test checks each saved history against the current workflow code. We add five scripted tasks, one for each other path, so the replay test covers them too. Two of them go through the new code of the PR triage and the spec translation changes.

**What the agent will do**
1. Add a small option to the harness in `apps/factory/test/replay/harness.ts`: a scenario can replace a fake activity and can name the patches that its history must contain, so a wrong recording fails at once.
2. Add five scenario files in `apps/factory/test/replay/scenarios/`: failure and retry with a stop, spec problem, PR triage, spec translation, and cancel.
3. Record the five histories with the record script into `apps/factory/test/histories/`, and run the replay test.
4. List the scenarios in the replay section of `docs/ARCHITECTURE.md`, and record the patch check in `docs/DECISIONS.md`.

**Result**
- Before: the replay test checks one path of a task. After: it checks six paths, and the triage and translation patches each have a history that goes through their new code.

**No change**
- The workflow code, the activities, the dashboard, the replay test file, and the existing happy-path history. The epic scenario is a different story.

**Risks and assumptions**
- The happy-path history already goes through the new translation branch. The translation scenario adds the path where the translation fails and the review continues.
- The recorded file names have the commit of the base branch, because the workflow code does not change in this story.

## Goal

Each task scenario of issue #55 has a recorded history in `apps/factory/test/histories/`, and `replay.test.ts` replays all of them. The histories of `task-pr-triage` and `task-spec-translation` contain the markers of the patches `pr-triage` and `spec-translation`.

## Current behavior

- `apps/factory/test/replay/harness.ts` has `recordScenario()` and `fakeTaskActivities({ behaviors, pipeline })`. `behaviors` replaces the result of `runAgentStep` for one step name. The other fake activities are fixed. For example, `translateSpec` always returns `{ ok: true }`, and `startPrRound` always returns `override: null`.
- `apps/factory/scripts/record-histories.ts` records each file of `test/replay/scenarios/`, or only the names that it gets as arguments. It writes `<scenario>.<short commit>.json`.
- `test/replay/scenarios/` has only `task-happy-path.ts`. `test/histories/` has only `task-happy-path.35455c0.json`. This history has the marker `spec-translation`: each manual spec review calls `patched('spec-translation')`. No history has the marker `pr-triage`.
- `taskWorkflow` paths that this story uses (`apps/factory/src/temporal/workflows.ts`):
  - `phase()`: a step result with an outcome other than `succeeded` gives `failed`. A stop gives `stopped`. Both wait for `retry`. A `cancel` during a running step cancels the activity, and the task ends `cancelled` with the result `{ cancelled: true }`.
  - A code result `blocked` gives `needs_spec_change`. `resolveProblem` with `change_spec` starts the spec in mode `problem` and a new review. `continue` starts the code again with the instruction.
  - `pr_ready` and a `prEvent` of kind `review` start a PR round. `triagePrRound()` calls `patched('pr-triage')` and runs the step `triage`. The route `code` starts the code. The route `spec` starts the spec in mode `pr_feedback`.
  - `specStage()` calls `translateSpec` after it sets `spec_review`. The workflow ignores an error of `translateSpec` (one attempt, no retry).

## Required behavior

Five new scenarios record with one command. Each scenario checks its states after the run and fails the recording when the task did not go the planned path. When a scenario names a patch and its history has no marker of that patch, the recording fails. `pnpm --filter factory test` replays all histories, old and new.

## Requirements

- R1. `FakeTaskOptions` in `harness.ts` gets an optional field `activities`: fake activities that replace the defaults with the same name. With no field, `fakeTaskActivities()` gives the same activities as now, so `task-happy-path` records the same history.
- R2. `Scenario` gets an optional field `patches: string[]`. `recordScenario()` throws when the history has no `MARKER_RECORDED` event of a patch for each listed ID. The error names the scenario and the missing patch. The script then stops and writes no file for this scenario.
- R3. `task-fail-retry` (`taskWorkflow`, `specApproval: auto`):
  - The first `code` run returns the outcome `failed`. The task goes to `failed` with step `code`. The scenario sends `retry`.
  - The second `code` run succeeds. The first `review` run heartbeats until it is cancelled. The scenario sends `stop` while the state is `reviewing`. The task goes to `stopped`. The scenario sends `retry`.
  - The task continues to `pr_ready`. The scenario sends `prEvent` `merged`.
  - `verify` checks that the states contain `failed`, then `coding`, then `stopped`, then `reviewing`, the last state is `merged`, and the result has `merged: true`.
- R4. `task-spec-problem` (`specApproval: manual`):
  - The first `code` run returns `blocked`. At `needs_spec_change`, the scenario sends `resolveProblem` `{ action: 'change_spec', instruction: <text> }`.
  - The spec runs again (version 2). At the second `spec_review`, the scenario approves version 2. (The first review is approved as version 1.)
  - The second `code` run returns `blocked` again. At the second `needs_spec_change`, the scenario sends `resolveProblem` `{ action: 'continue', instruction: <text> }`.
  - The third `code` run succeeds. At `pr_ready`, the scenario sends `merged`.
  - `verify` checks two `needs_spec_change` states, two `spec_review` states, the second `spec_review` after the first `needs_spec_change`, and the end `merged`. A fake `runAgentStep` records the `specMode` of the spec runs and the instruction of the third code run; `verify` checks `['new', 'problem']` and that the instruction contains the `continue` text.
- R5. `task-pr-triage` (`specApproval: auto`, `patches: ['pr-triage']`):
  - At the first `pr_ready`, the scenario sends `prEvent` `{ kind: 'review', reviewIds: [1] }`. The first `triage` run returns `prRoute: 'code'`. The code and the review run, and the PR updates.
  - At the second `pr_ready`, the scenario sends `{ kind: 'review', reviewIds: [2] }`. The second `triage` run returns `prRoute: 'spec'`. The spec runs in mode `pr_feedback`, then the code and the review.
  - At the third `pr_ready`, the scenario sends `merged`.
  - `verify` checks three `pr_ready` states, the end `merged`, the result `prRounds: 2`, and the spec modes `['new', 'pr_feedback']`.
- R6. `task-spec-translation` (`specApproval: manual`, `patches: ['spec-translation']`):
  - A fake `translateSpec` returns `{ ok: true }` for version 1 and throws an error for version 2.
  - At the first `spec_review`, the scenario sends `requestChanges`. At the second `spec_review`, it approves version 2. At `pr_ready`, it sends `merged`.
  - `verify` checks that `translateSpec` got versions `[1, 2]`, the end `merged`, and the result `merged: true`. The error of the translation does not stop the review.
- R7. `task-cancel` (`specApproval: auto`):
  - The first `code` run heartbeats until it is cancelled. The scenario sends `cancel` while the state is `coding`.
  - `verify` checks the last state `cancelled` with step `code`, and the result `cancelled: true`. No state after `coding` is `reviewing` or `pr_ready`.
- R8. `test/histories/` has one new JSON file for each of the five scenarios. Each file name is `<scenario>.<short commit>.json`. The file `task-happy-path.35455c0.json` does not change, and no second happy-path file is added.
- R9. `pnpm --filter factory record-histories task-fail-retry task-spec-problem task-pr-triage task-spec-translation task-cancel` records the five files. With no arguments, the script records all six scenarios.
- R10. `pnpm --filter factory test` passes and replays the six files. Typecheck and lint pass.
- R11. The replay section of `docs/ARCHITECTURE.md` lists the scenarios and the path of each one in one line, and tells about the field `patches`.

## Design

### Harness (`apps/factory/test/replay/harness.ts`)

- `FakeTaskOptions.activities?: Record<string, (...args: never[]) => unknown>`. `fakeTaskActivities()` spreads it last over the default object.
- `Scenario.patches?: string[]`. After `handle.fetchHistory()`, `recordScenario()` reads the events of type `MARKER_RECORDED` with the marker name `core_patch`. It decodes `details['patch-data'].payloads[0]` (JSON `{"id": "...", "deprecated": false}`) with the default payload converter of `@temporalio/common`. It throws when a listed ID is missing.
- Add an exported helper `untilCancelled(): Promise<StepResult>` for a step that waits for a stop or a cancel. It uses the same loop as the test `stops a running step and continues after retry` in `test/workflow.test.ts`: `Context.current().heartbeat()`, `ctx.sleep(50)`, and `CancelledFailure` when the sleep throws. The worker already has a heartbeat throttle of 100 ms.

### Scenarios

Each file in `apps/factory/test/replay/scenarios/` exports a default `Scenario`, like `task-happy-path.ts`. A scenario that records the calls of an activity keeps the list in a variable of its module and clears it in its `activities` function, so a second recording in the same process starts empty.

Before a signal that must find a running step (`stop`, `cancel`), the drive function waits for the state and then about 300 ms, as the existing workflow test does, so the activity has started.

```mermaid
stateDiagram-v2
  [*] --> coding
  coding --> failed: fail-retry, first code run fails
  failed --> coding: retry
  coding --> reviewing
  reviewing --> stopped: fail-retry, stop
  stopped --> reviewing: retry
  coding --> needs_spec_change: spec-problem, blocked
  needs_spec_change --> spec_review: change_spec
  needs_spec_change --> coding: continue
  coding --> cancelled: cancel scenario
  reviewing --> pr_ready
  pr_ready --> triage: pr-triage, review
  triage --> coding: route code
  triage --> spec_review: route spec
  pr_ready --> merged
```

### Recording

The code step runs the command of R9 with the five names. The file names get the short commit of the HEAD at that time. The workflow code does not change in this story, so this commit has the same workflow code as the branch.

### Decisions

Add to the section "Replay test with recorded histories" of `docs/DECISIONS.md`: a scenario can name the patches that its history must contain, and the record script refuses a history with no such marker. Reason: a change of a scenario or of the defaults can move the task off the patched path with no visible error.

## Tests

- `pnpm --filter factory record-histories <five names>` ends with code 0 and writes five files.
- `pnpm --filter factory test` runs `replay.test.ts`, and each of the six files replays.
- Search each new history for the `core_patch` markers: `task-pr-triage` has `pr-triage`, and `task-spec-translation` has `spec-translation`.
- By hand, one time: set `patches: ['epic-final-sync']` on `task-cancel` and run the script. It must fail with a message that names the patch. Revert the change.
- Typecheck and lint of `apps/factory`.

## Out of scope

- The epic scenario and the `epic-final-sync` patch (story `replay-epic-scenario`).
- A change of `taskWorkflow`, the activities, or `replay.test.ts`.
- The PR route `reply`, the timeout of open questions, the round limits, and the PR close and reopen.
- A new record of `task-happy-path`.
