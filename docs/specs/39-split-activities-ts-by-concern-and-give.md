## Summary

**Problem**
- The file that holds all the work steps of the factory (the "activities") has about 1150 lines. One very large function contains the GitHub status, the PR flow, the repository copies, the secrets, the stop handling, and the spec save. It is hard to read, to test, and to change safely.
- Some parts of it have no tests (the PR flow and the commit of the approved spec), and two small parts of the stop handling are confusing.

**Idea**
- We cut the file into small files, one for each concern. Each file gets the same set of shared services (database, GitHub, Git, runners) as an input. The main file only joins them.
- The agent run gives its result back as a return value, not by writing into a shared object deep in the call chain. Then the code that decides "stopped, failed, or continue" gets everything that it needs in one value.
- The behavior of the factory does not change. New tests cover the PR flow and the spec commit.

**What the agent will do**
1. Move the code of `apps/factory/src/temporal/activities.ts` into new files in the same folder: the run timers and the stop decision, the project check, the PR flow, the issue status, the agent input, the save of the result, the agent run, and the small task actions.
2. Change the agent run so that it returns its result, the check result, and the error, instead of writing them into a shared object.
3. Make the stop decision carry the agent result, and remove a line that can never run.
4. Add tests for the PR flow and for the commit of the approved spec, with a fake GitHub, in `apps/factory/test/`.
5. Update the test that finds the output files that the code reads, and the architecture document, to the new file names.

**Result**
- One file of about 1150 lines → about nine files, each not more than about 300 lines.
- PR flow and spec commit: no tests → tests for the main cases.
- For the user and the operator: no difference.

**No change**
- The workflow (`workflows.ts`), the activity names and their inputs and outputs, the heartbeat and time limit behavior of issue #29, the database, the dashboard, and the pipeline settings.

**Risks and assumptions**
- A behavior change can hide in the move. The existing tests of the agent step must pass with no change to their expectations.
- Other open branches that change `activities.ts` will get merge conflicts.

## Goal

Make the activity code of the factory easy to read and to test. Give each concern its own module. Give the run timers (`RunControl`) one clear owner. Keep the behavior the same.

## Current behavior

- `apps/factory/src/temporal/activities.ts` has 1145 lines. `createActivities(deps)` (lines 106-782) is one closure that contains `publishStatus`, `approvedSpecLink`, `requireTask`, `pushAndUpsert`, `announcePullRequests`, `prepareRepository`, `loadSecrets`, `withRunnerSlot`, `collectInputs`, `runInSlot`, `makeFinish`, `classifyAbort`, `persistResult`, `importBranches`, `saveSpecOutput`, `readEvidence`, and the activities `recordState`, `loadPipeline`, `commitSpec`, `recordDecision`, `openPullRequest`, `runAgentStep`.
- `Execution` (`{ result, checkResult, baseSha }`, line 812) is a mutable out-parameter. `runInSlot` writes `exec.baseSha`. `executeInWorkspace` writes `exec.result` and `exec.checkResult`. `runAgentStep` reads them after a throw, in `makeFinish` (`exec.result?.model`), in `classifyAbort`, and in `persistResult`.
- `executeInWorkspace` (line 986) has 8 positional parameters.
- The check option type `{ baseSha; branch; round; issueBody; signal; emit }` is written two times: in `execCheck` and in `runCheck`.
- `classifyAbort`: the `'limit'` case falls through into `'secret'` with a comment between them. The `'continue'` case has `throw thrown`, but `decideAbort` gives `'continue'` only when there is a result and no error, so this line cannot run.
- `decideAbort(reason, thrown, hasResult, step)` returns `{ kind: 'continue' }` with no result.
- `openPullRequest` and `commitSpec` have no tests. `announcePullRequests` has no test.
- `test/prompts.test.ts` reads `src/temporal/activities.ts` to find the `['out/...']` files that the code reads.

## Required behavior

- The code is in modules by concern. `createActivities` only joins them and returns the same activity object.
- The agent run returns its result. No function writes into an object of its caller.
- All activities have the same names, inputs, outputs, logs, events, database writes, and errors as before.
- New tests cover `openPullRequest` and `commitSpec`.

## Requirements

- R1. No new or changed file in `apps/factory/src/temporal/` has more than 300 lines (check with `wc -l`). `workflows.ts` (324 lines) does not change; the issue limit is "about 300".
- R2. `activities.ts` contains `createActivities` and the re-exports of R11. `createActivities` has no business logic: each activity is a call into a module, with `deps` and the input. The type `Activities = ReturnType<typeof createActivities>` has the same keys and signatures as before: `recordState`, `loadPipeline`, `commitSpec`, `recordDecision`, `openPullRequest`, `runAgentStep`.
- R3. The modules are as in the table of the Design section. Each module function that needs services gets `deps: Deps` (or a part of it) as a parameter. No module keeps state at module level, except constants.
- R4. The interface `Execution` does not exist. `executeInWorkspace` and `runInSlot` return a value of type `RunAttempt` = `{ result: AgentResult | null; checkResult: CheckResult | null; baseSha: string | null; error: unknown }`. `error` is `null` when no error occurred. `runInSlot` does not throw: it catches each error and puts it in `error`, with the parts that were ready before the error.
- R5. When the agent returns a result and a later step (the check, or an abort) throws, `RunAttempt.result` still contains the agent result. So the run record still gets the model of the agent result, as now.
- R6. `executeInWorkspace` takes one options object (`runner`, `spec`, `agentInput`, `agent`, `check`, `control`, `baseSha`, `branch`).
- R7. The type `CheckRunOptions = { baseSha: string; branch: string; round: number; issueBody: string; signal: AbortSignal; emit: Emit }` is defined one time in `check.ts`. `execCheck` and `runCheck` use it.
- R8. `decideAbort(reason, thrown, result: AgentResult | null, step)` returns `{ kind: 'continue'; result: AgentResult }` in the continue case. The other cases and their order do not change.
- R9. `classifyAbort` has `case 'limit':` and `case 'secret':` next to each other, with the two comments above them. The `'continue'` case is `return { result: d.result }`, with no `throw`.
- R10. Only `runAgentStep` calls `startControl` and `control.dispose()`. `control.stopTimeLimit()` is called one time in `runAgentStep`, after `runInSlot` returns. Other functions get the `RunControl` only as a parameter and do not call `dispose` or `stopTimeLimit`.
- R11. The names that other files import from `./temporal/activities` stay importable from there: `createActivities`, `Activities`, `closeInterruptedLogs`, `StepInput`, `StepResult`, `SpecMode`, `decideAbort`, `describeInput`, `inputParts`, `parseCheckFindings`. (`activities.ts` re-exports them. `workflows.ts` uses only `import type`, so the workflow bundle gets no new runtime import.)
- R12. All existing tests pass with no change to their expectations. The only allowed test changes: the `decideAbort` calls in `test/activities-helpers.test.ts` give a result object or `null` instead of a boolean, and check `result` in the continue case; `test/prompts.test.ts` reads all `.ts` files of `src/temporal/` instead of `activities.ts`.
- R13. New tests for `commitSpec` (see Tests T1-T3) pass.
- R14. New tests for `openPullRequest` and `announcePullRequests` (see Tests T4-T8) pass.
- R15. `pnpm lint` and the type check pass.
- R16. `docs/ARCHITECTURE.md` names the new modules where it names `temporal/activities.ts`. `docs/DECISIONS.md` gets a short section "Activities by concern" with the module rule (R3) and the return value rule (R4).

## Design

### Modules

All files are in `apps/factory/src/temporal/`. The line counts are estimates.

| File | Contents | Lines |
|---|---|---|
| `deps.ts` | `Deps`, `Task`, `StepInput`, `StepResult`, `SpecMode`, `CheckResult`, `PROTECTED_PATHS`, `branchFor`, `repoOf(config, repo)`, `taskUrl(config, taskId)`, `requireTask(store, taskId)`, shared `dec`/`enc` | ~110 |
| `run-control.ts` | `AbortReason`, `RunControl`, `startControl`, `AbortDecision`, `decideAbort`, `FinishRun`, `makeFinish`, `classifyAbort` | ~160 |
| `check.ts` | `CheckRunOptions`, `CHECK_TAIL_LINES`, `execCheck`, `runCheck`, `parseCheckFindings` | ~110 |
| `status.ts` | `publishStatus(deps, taskId, state, error?)`, `statusComment` | ~60 |
| `pull-request.ts` | `openPullRequest(deps, input)`, `pushAndUpsert`, `announcePullRequests`, `approvedSpecLink` | ~180 |
| `agent-input.ts` | `RunContext`, `CollectedInputs`, `prepareRepository`, `describeCheckout`, `loadSecrets`, `collectInputs`, `inputParts`, `describeInput`, `buildAgentInput` | ~200 |
| `step-result.ts` | `SavedResult`, `persistResult`, `importBranches`, `saveSpecOutput`, `splitBlocksSafe`, `readEvidence`, `EVIDENCE_MAX`, `keepsWork`, `protectedFinding` | ~170 |
| `agent-step.ts` | `runAgentStep(deps, input)`, `RunAttempt`, `runInSlot`, `withRunnerSlot`, `executeInWorkspace`, `closeInterruptedLogs` | ~250 |
| `task.ts` | `recordState`, `loadPipeline`, `commitSpec`, `recordDecision` | ~110 |
| `activities.ts` | `createActivities`, `Activities`, re-exports | ~40 |

The function bodies move with no change, except the changes of R4-R10. The text of logs, events, comments, and errors does not change.

```mermaid
flowchart TD
  A[activities.ts createActivities] --> T[task.ts]
  A --> P[pull-request.ts]
  A --> S[agent-step.ts]
  T --> ST[status.ts]
  P --> ST
  S --> RC[run-control.ts]
  S --> I[agent-input.ts]
  S --> C[check.ts]
  S --> R[step-result.ts]
  T --> D[deps.ts]
  P --> D
  S --> D
  I --> D
  R --> D
```

### Agent run returns its result

```ts
interface RunAttempt {
  result: AgentResult | null;
  checkResult: CheckResult | null;
  baseSha: string | null;
  error: unknown; // null: no error
}
```

- `executeInWorkspace(o)` starts the workspace, runs the agent and the check, and always removes the workspace (as now). It catches an error of `runner.start`, `agent.run`, or `runCheck` and returns it in `error`, with `result` set when `agent.run` returned. It uses `o.baseSha ?? ''` for the check, as now.
- `runInSlot(ctx, run, control)` sets `baseSha` from `prepareRepository`, then calls `withRunnerSlot`. It catches each error (also of `prepareRepository`, `loadSecrets`, `pool.acquire`, `collectInputs`) and returns the `RunAttempt`.
- `runAgentStep`:

```ts
const control = startControl(ctx, step, events, runId);
try {
  const attempt = await runInSlot(ctx, run, control);
  control.stopTimeLimit();
  const finish = makeFinish(store, runId, control, Date.now() - started, attempt.result?.model);
  const verdict = await classifyAbort(step, control, attempt.error, attempt.result, finish);
  if ('done' in verdict) return verdict.done;
  // persistResult gets attempt.checkResult and attempt.baseSha, as before.
} finally {
  control.dispose();
}
```

- `stopTimeLimit()` runs when `runInSlot` returns, which is the same point as the `finally` of today. `runInSlot` does not throw, so the time limit always stops at that point.
- `classifyAbort(step, control, thrown, result, finish)` calls `decideAbort(control.reason(), thrown, result, step)`. The `infra` case throws `thrown`, as now.

### Stop decision

```ts
type AbortDecision =
  | { kind: 'cancel' } | { kind: 'shutdown' }
  | { kind: 'limit'; error: string } | { kind: 'secret'; error: string }
  | { kind: 'infra'; error: string } | { kind: 'continue'; result: AgentResult };
```

`decideAbort`: `if (thrown || !result) return infra; return { kind: 'continue', result };`.

### Test helper

`test/helpers/activities-env.ts`:
- Option `github?: Partial<FakeGitHub>` that replaces fields of the fake GitHub. A new export `recordingGitHub()` gives `write: true`, records the calls of `setStatusLabel`, `comment`, and `upsertPullRequest`, and returns `{ number: 7, url: 'https://github.com/test/demo/pull/7', created }` from `upsertPullRequest` (`created` is a setting).
- The memory store gets the methods that the two activities need: `latestSpec`, `setApprovedSpec`, `listTaskRepos`, `listRuns`, `listProblems`, `setTaskPr`, `setStatusLabel`, `setTaskRepoPr`, and a `getTaskExtra` that can return a pipeline and an approved spec. It records the writes so that the tests can read them.
- The environment returns `activities` and the path of the local origin, so that a test can call `commitSpec` and `openPullRequest` and read the origin with `git`.

## Tests

New file `apps/factory/test/pull-request.test.ts` (or new `describe` blocks in `test/activities.test.ts`). They use the real `GitMirror` with the local origin of `activityEnv`.

- T1 (`commitSpec`): the input version is not the last spec version → throws a non-retryable `ApplicationFailure` with the text "is not the last version".
- T2 (`commitSpec`): the code agent has no repository (simulated) → returns `{ sha: 'simulated' }`, records the approved spec with the sha `simulated`, and makes no commit.
- T3 (`commitSpec`): the code agent needs a repository (`GitEditAgent`) → the mirror branch `factory/1` has a new commit with the spec file at the path of `specPathFor`. The content ends with one newline. The commit message contains "Add the approved spec v1 for #1". The store records the task branch and the approved spec with the commit sha.
- T4 (`openPullRequest`): `github.write` is false and the task has a branch → note "Simulated PR (GitHub writes are off)…". No `upsertPullRequest` call.
- T5 (`openPullRequest`): `github.write` is true and the task has no branch → note with "no task branch". No push.
- T6 (`openPullRequest`): `github.write` is true and the task branch has a new commit → the origin gets the branch, `upsertPullRequest` gets head `factory/1`, base `main`, the draft value, and a body with the commit subject. The store records the PR number and URL. The issue gets the `pr_ready` label and one comment with the PR URL. The note starts with "PR test/demo#7".
- T7 (`openPullRequest`): the PR exists already (`created: false`) → the label is set, no comment.
- T8 (`announcePullRequests`): `setStatusLabel` throws → `openPullRequest` still returns the note. No throw.
- T9: `test/activities-helpers.test.ts`: `decideAbort` with a result and no error returns `{ kind: 'continue', result }`; with `null` result returns `infra`.
- T10: all existing tests in `test/activities.test.ts` (R3-R29 cases) and `test/workflow.test.ts` pass with no change.
- T11: a check in CI or by hand: `wc -l apps/factory/src/temporal/*.ts` shows no file above 300 lines, except the unchanged `workflows.ts`.

## Out of scope

- Changes of the behavior, the log texts, the activity API, or the workflow.
- The non-null assertions (`!`) and other lint warnings.
- Tests for `loadPipeline`, `recordState`, and `recordDecision`.
- A split of `workflows.ts` (324 lines). The 300 line limit is for the new activity modules; `workflows.ts` is not touched by this task.
