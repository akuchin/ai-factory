## Summary

**Problem**
- A change of the task workflow code can break a task that already runs. The error shows only after a deploy: the old task stops with a "nondeterminism" error, because the new code does not give the same steps as its saved history.
- No test finds this before the merge.

**Idea**
- Temporal (the engine that runs the task workflow) saves each step of a task in a history. A worker can "replay" a saved history on new code and report each step that does not match.
- We run one fixed task scenario with fake steps in a local test server, save its history to a file in the repository, and add a test that replays all saved files on the current code. The old files stay, so a later change must still match the tasks that started on the old code.

**What the agent will do**
1. Add a record harness in `apps/factory/test/replay/harness.ts` that runs one scenario with fake steps on a local test server and returns its history.
2. Add the first scenario in `apps/factory/test/replay/scenarios/task-happy-path.ts`: spec, a change request in the spec review, a new spec version, manual approval, code, review, pull request, merge.
3. Add the command `pnpm --filter factory record-histories` (`apps/factory/scripts/record-histories.ts`), which records each scenario to `apps/factory/test/histories/<scenario>.<commit>.json`.
4. Add the replay test `apps/factory/test/replay.test.ts`, which replays each saved file and names the file when it fails.
5. Record and commit the first history file.
6. Describe the process in `docs/ARCHITECTURE.md` and the decision in `docs/DECISIONS.md`.

**Result**
- Before: a workflow change that breaks running tasks passes all tests. After: the normal test command fails and names the history file that does not replay.

**No change**
- The workflow code, the activities, and the existing workflow tests do not change. The other scenarios (failure, problem, PR triage, translation, cancel, epic) come in the next stories.

**Risks and assumptions**
- The text of a spec review comment is in the database, not in the workflow. The workflow sees only the "Request changes" signal, so the scenario has no comment text.
- The commit in the file name is the current Git commit. A person records after the commit of the workflow change.
- The replay test needs no Temporal server, so it adds only a few seconds to the test run.

## Goal

One command records the histories of the replay scenarios. `pnpm --filter factory test` replays all recorded histories on the current workflow code and fails on each mismatch.

## Current behavior

- `apps/factory/src/temporal/workflows.ts` has `taskWorkflow` and `epicWorkflow` with three patches (`pr-triage`, `spec-translation`, `epic-final-sync`).
- `test/workflow.test.ts`, `test/epic-workflow.test.ts`, and `test/sim-outcomes.test.ts` start new workflows on the current code in `TestWorkflowEnvironment`. No test replays a history that an older version of the code made.
- `apps/factory/package.json` has no `record-histories` script. `apps/factory/test/histories/` and `apps/factory/test/replay/` do not exist.

## Required behavior

- A scenario is one file in `apps/factory/test/replay/scenarios/`. It tells the workflow, the input, the fake activities, and a drive function that sends signals.
- `pnpm --filter factory record-histories [name...]` runs the scenarios on the time-skipping test server and writes one history file for each.
- `replay.test.ts` replays each history file as a separate test case.

```mermaid
flowchart LR
  S[scenarios/*.ts] --> R[record-histories]
  R --> H[(test/histories/*.json)]
  H --> T[replay.test.ts]
  W[src/temporal/workflows.ts] --> T
  T -->|mismatch| F[test fails with file name]
```

## Requirements

- R1. `apps/factory/test/replay/harness.ts` exports a `Scenario` type and a function `recordScenario(scenario)`. The function starts `TestWorkflowEnvironment.createTimeSkipping()`, a `Worker` with `workflowsPath` of `src/temporal/workflows.ts` and the fake activities of the scenario, starts the workflow, runs the drive function, waits for the workflow result, and returns `handle.fetchHistory()`. It tears down the worker and the environment, also on an error.
- R2. `Scenario` has: `name` (the file name part), `workflow` (`'taskWorkflow' | 'epicWorkflow'`), `input` (`TaskWorkflowInput`), `activities` (a function that gets a state log and returns the activity object), and `drive` (an async function that gets a driver with `signal(definition, ...args)` and `waitState(state, n?)`). The type does not limit the workflow to `taskWorkflow`, so the epic story can use the same harness.
- R3. The harness exports `fakeTaskActivities(opts)`, the fake activities of a task, as in `test/workflow.test.ts`: `recordState`, `loadPipeline`, `commitSpec`, `translateSpec`, `acceptRecommended`, `startPrRound`, `answerPrRound`, `recordDecision`, `openPullRequest`, and `runAgentStep` with per-step behaviors. A spec step that succeeds gets the next spec version. The pipeline is `defaultPipeline('simulated')` from `test/helpers/defaults.ts` with the overrides of the scenario.
- R4. `waitState` fails with the list of seen states when the state does not come in the time limit. `recordScenario` fails when the workflow does not end.
- R5. `apps/factory/test/replay/scenarios/task-happy-path.ts` default-exports a `Scenario` with `specApproval: 'manual'` and `epic.autoSplit: false`. The drive: wait for `spec_review`, send `requestChanges`, wait for the second `spec_review`, send `approveSpec` with version 2, wait for `pr_ready`, send `prEvent` with `{ kind: 'merged' }`. The workflow ends with `merged: true`. Before the save, the scenario checks that the state `spec_review` came two times, that `coding`, `reviewing`, and `pr_ready` came after the approval, and that the last state is `merged`.
- R6. `apps/factory/scripts/record-histories.ts` loads each `*.ts` file in `test/replay/scenarios/`, or only the scenarios whose names are given as arguments. An unknown name stops the script with an error that lists the known names. The scenarios run one after the other.
- R7. The script gets the short commit from `git rev-parse --short HEAD`. It writes `test/histories/<scenario>.<commit>.json` with `historyToJSON()` from `@temporalio/common/lib/proto-utils`. It overwrites only a file with the same scenario and the same commit. It does not delete or change other files. It prints the path of each file that it writes.
- R8. `apps/factory/package.json` has `"record-histories": "node --import tsx scripts/record-histories.ts"`.
- R9. `apps/factory/test/replay.test.ts` reads each `*.json` file in `test/histories/` with `historyFromJSON()`. It replays each file in a separate test case named with the file name. It calls `Worker.runReplayHistories()` with the current `workflowsPath` and `{ workflowId: <file name>, history }`. A result with an `error` fails the test case with the file name and the error. A `DeterminismViolationError` and each other replay error fail the test.
- R10. `replay.test.ts` has one test case that fails when `test/histories/` has no `*.json` file.
- R11. The repository contains `apps/factory/test/histories/task-happy-path.<commit>.json`, recorded with the command of R8. `replay.test.ts` passes on it.
- R12. `docs/ARCHITECTURE.md` has a section "Replay test of the workflows". It tells: what the replay test finds; how to record (`pnpm --filter factory record-histories [name...]`); when to record (after a commit of a workflow change that adds a `patched()`, and for a new scenario); that the old files stay, because they show that the old branch of each patch still replays; that a change of the workflow code must pass the replay test.
- R13. `docs/DECISIONS.md` has a new entry "Replay test with recorded histories" with the date 2026-11-20: the histories are files in the repository, the old files stay, the file name contains the scenario and the commit, and each workflow change must pass the replay test.
- R14. `pnpm --filter factory typecheck` and `pnpm --filter factory test` pass. The workflow code does not change.
- R15. A by-hand check: change the order of two activities in `taskWorkflow` with no `patched()`, run `replay.test.ts`, and see that it fails. Then undo the change. The PR text tells the result. The change is not committed.

## Design

- Files:
  - `apps/factory/test/replay/harness.ts`: `Scenario`, `Driver`, `recordScenario()`, `fakeTaskActivities()`.
  - `apps/factory/test/replay/scenarios/task-happy-path.ts`.
  - `apps/factory/scripts/record-histories.ts`.
  - `apps/factory/test/replay.test.ts`.
  - `apps/factory/test/histories/task-happy-path.<commit>.json`.
- The harness copies the needed parts of the fake activities from `test/workflow.test.ts`. It does not change `workflow.test.ts`: a shared refactor of the test files is out of scope.
- The harness calls `Runtime.install({ logger: new DefaultLogger('WARN') })` one time. `replay.test.ts` does the same. Vitest runs each test file in a separate fork (`pool: 'forks'`), so the two calls do not collide.
- The drive does not wait for `handle.result()` before the merge signal: with no timer, the time-skipping server skips to the timeout (the same limit as in `workflow.test.ts`).
- The script finds the scenario files with `readdirSync` and loads each with a dynamic `import()`, so the next stories add a scenario with one new file and no change of the script.
- The history JSON is the format of `historyToJSON()`. The replay uses the file name as the workflow ID, because the ID in the history is a random test ID.
- The replay needs no server: `Worker.runReplayHistories()` runs the workflow code in a local sandbox.
- Recording on the current code gives a history with the markers of the patches that the scenario passes. This is the expected result: the patch markers of new tasks are the normal case.

## Tests

- `replay.test.ts`: one test case for each history file (R9), and the empty-directory check (R10).
- The scenario checks its state order before the save (R5), so a wrong scenario does not write a history.
- By hand: `pnpm --filter factory record-histories` writes the file (R7, R11); `pnpm --filter factory record-histories nope` fails with the list of names (R6); a changed activity order makes the replay fail (R15).
- `pnpm --filter factory typecheck` (R14).

## Out of scope

- The other task scenarios (failure and retry, spec problem, PR triage, translation, cancel): story `replay-task-scenarios`.
- The epic scenario and the `epic-final-sync` patch: story `replay-epic-scenario`.
- A change of `workflows.ts`, of the activities, or of `test/workflow.test.ts`.
- A CI job only for the replay test: the normal test command runs it.
