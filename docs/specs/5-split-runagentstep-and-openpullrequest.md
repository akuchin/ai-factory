## Summary

**Problem**
- The code that runs one agent step is one function of about 360 lines, and the code that opens the pull request is one function of about 110 lines. They are hard to read, to review, and to change safely.

**Idea**
- We cut these long functions into small named functions. Each one does one part of the run: get the repository, build the agent input, run in the container, save the result, decide what a stopped run gives.
- The pull request flow for the main repository and for each additional repository becomes one shared function. The behavior, the log texts, and the order of the operations stay the same.

**What the agent will do**
1. Split the agent step in `apps/factory/src/temporal/activities.ts` into small functions, so that each part of a run has a name and can be read alone.
2. Replace the long input log line with a list of parts that are joined, so that the text is easy to change.
3. Merge the two copies of the push-and-open-PR flow in the same file into one function.
4. Add one helper that loads a task or stops with a clear error, and use it in each place that repeats this code.
5. Split the check runner in the same file, so that no function there is longer than about 80 lines.
6. Add unit tests in `apps/factory/test/` for the new helpers that have no outside access.

**Result**
- Before: two very long functions with many changing variables → after: small functions of 80 lines or less; the factory acts exactly as before.

**No change**
- The workflow, the database, the pipeline settings, the dashboard, the agents, the runners, the PR text, and the log texts.

**Risks and assumptions**
- Risk: a refactor changes the order of operations or a log text by mistake. The tests and a line-by-line review reduce this risk.
- Assumption: "about 80 lines" lets the main step function be up to about 90 lines.

## Goal

Make `apps/factory/src/temporal/activities.ts` easy to read and to change. Keep the behavior the same.

## Current behavior

- `runAgentStep` (lines 340-698) does all parts of one run in one function: it loads the task, starts the run record, fetches the repository and makes the bundles, resolves the secrets, gets a runner slot, collects the inputs, writes the "Input: ..." log line, starts the workspace, runs the agent and the check, removes the workspace, classifies the abort reason, imports the branch bundles, checks the protected paths, saves the spec (with the Mermaid check and the comments), the problem report, the checkpoint, and the evidence.
- It has these mutable variables: `reason`, `lastUsage`, `result`, `checkResult`, `currentBase`, `sentComments`, `thrown`, `lease`, `repository`, `specVersion`, `mermaidErrors`, `evidence`.
- `reason` is set in a closure. TypeScript narrows it to `null`, so the code uses the cast `const why = reason as AbortReason | null` (line 568).
- The "Input: ..." log line (lines 477-489) is one template string with many nested ternaries.
- `openPullRequest` (lines 225-337) has two copies of the same flow: fetch, log, push, `upsertPullRequest`, `prBody`. One copy is in the loop over the "with" repositories, one is for the main repository.
- Four places (`loadPipeline`, `commitSpec`, `openPullRequest`, `runAgentStep`) repeat `store.getTask(id)` and `if (!task) throw ApplicationFailure.nonRetryable(...)`. Note: `publishStatus` returns when the task does not exist. It does not throw. It keeps this behavior. The issue tells of 5 copies; the code has 4 with a throw.
- `runCheck` (lines 732-819) has about 88 lines.

## Required behavior

- The public interface does not change: `createActivities`, `Activities`, `StepInput`, `StepResult`, `SpecMode`, `PROTECTED_PATHS`, `branchFor`, `closeInterruptedLogs`, `Deps`.
- Each activity gives the same results, the same thrown errors (type, message, retryable or not), the same store calls in the same order, and the same events with the same texts as before.
- The code is in small functions with names.

## Requirements

- R1. No function in `apps/factory/src/temporal/activities.ts` has more than 80 lines, except `runAgentStep`, which has not more than 90 lines. The returned object of `createActivities` is not a function and has no limit, but each method in it obeys the limit.
- R2. `runAgentStep` uses these helpers (the names can change a little): `prepareRepository`, `buildAgentInput` (or `collectInputs`), `executeInWorkspace`, `classifyAbort`, `persistResult`.
- R3. The cast `reason as AbortReason | null` is removed. No other cast replaces it. The abort reason is read through a function or an object property, for example `control.reason()`.
- R4. A helper `describeInput(parts)` builds the "Input: ..." log text from an array of parts with `join(', ')`. For each input combination, the text is equal to the text of the old code, character by character.
- R5. `requireTask(taskId)` loads the task or throws `ApplicationFailure.nonRetryable('Task <id> does not exist.')`. All places that throw this error use it. No copy of the old pattern stays. `publishStatus` keeps its "return when missing" behavior.
- R6. One function (for example `pushAndUpsert`) does fetch, log, push, and `upsertPullRequest` with `prBody` for one repository. `openPullRequest` calls it for each "with" repository and for the main repository. The rules stay: a "with" repository with no new commits gets no push and no PR; the main repository gets a push and a PR also with no new commits; the main PR lists the other PRs; only the main PR gets the findings and the evidence; a "with" PR gets `partOf`.
- R7. `classifyAbort` gives, for each case, the same run state, error text, thrown error, or returned `StepResult` as the old code: `stop` → run `cancelled`, throw `CancelledFailure`; `shutdown` → run `interrupted`, throw retryable `WorkerShutdown`; `time_limit` and `cost_limit` → run `failed`, return a failed result, nothing saved; `SecretError` → run `failed`, return a failed result; other error or no result → run `failed` with "Infrastructure error: ...", throw the error. The check order is the same: the abort reason first, then the thrown error.
- R8. `runCheck` is split. The parse of `out/check.json` into findings goes to its own function (for example `parseCheckFindings(raw, emit)`).
- R9. The workspace is always removed, the heartbeat and the time limit timers are always cleared, and the runner lease is always released, also after an error. The order is the same as before: remove the workspace, then clear the timers, then release the lease.
- R10. The comments are marked as sent before the workspace starts, as before.
- R11. A failure in the save of the result (bundles, protected paths, spec, problem) finishes the run as `failed` with "Cannot save the result: ..." and throws the error, as before. The checkpoint and the evidence are saved after this part, as before.
- R12. `pnpm typecheck` and `pnpm test` pass. The existing tests do not change, except imports if necessary.
- R13. New unit tests cover `describeInput`, `classifyAbort` (the pure decision part), and `parseCheckFindings`.

## Design

Keep all code in `activities.ts`. Pure helpers are module-level functions and are exported for the tests. Helpers that need `deps` are inner functions of `createActivities`, next to `publishStatus`.

### Run control

A small object replaces `reason`, `stopWith`, `lastUsage`, and the timers:

```ts
interface RunControl {
  signal: AbortSignal;
  stop(r: AbortReason): void;     // the first reason wins
  reason(): AbortReason | null;   // a function call: no narrowing problem
  usage(): Usage;                 // the last usage event
  emit: (s: EventSource, b: EventBody) => void; // writes the event, tracks usage and the cost limit
  dispose(): void;                // clears the heartbeat and the time limit
}
```

`startControl(ctx, step, events, runId)` creates it.

### Steps of runAgentStep

```mermaid
flowchart TD
  A[requireTask and startRun] --> B[startControl]
  B --> C[prepareRepository]
  C --> D[resolve secrets]
  D --> E[acquire runner slot]
  E --> F[collectInputs and describeInput log]
  F --> G[executeInWorkspace]
  G --> H{classifyAbort}
  H -- throw or failed result --> X[end]
  H -- continue --> I[persistResult]
  I --> J[saveCheckpoint and evidence]
  J --> K[finish and return StepResult]
```

- `prepareRepository(repo, task, emit)` → `RepositoryInput`. It has the code of lines 401-433, with a helper `bundleFor(m, branch)` that is shared by the main and the "with" repositories. The caller reads `baseSha` from the returned value; `currentBase` is not a `let`.
- `collectInputs(...)` reads the checkpoint, the specs, the comments, the problem, `specBase`, the check, and `prepare`. It marks the comments as sent. It returns one object.
- `describeInput(parts)` (pure) returns the text. Example of the parts: `['issue text', 'no checkpoint', 'spec v2', '3 comments']` → `Input: issue text, no checkpoint, spec v2, 3 comments.`
- `buildAgentInput(...)` (pure) returns `AgentInput`.
- `executeInWorkspace(runner, startOptions, agentInput, check, ...)` → `{ result, checkResult }`. It starts the workspace, runs the agent and the check, and removes the workspace in `finally`.
- The outer `try/catch/finally` of `runAgentStep` keeps `thrown` as the result of the catch, for example `const outcome = await attempt().then(ok, err)`. `lease` stays local to the slot helper, which releases it in `finally`.
- `finish` becomes an inner function `finishRun(runId, control, started, model)` or a closure made once; it keeps the same `store.finishRun` and `run.finished` event.
- `decideAbort(reason, thrown, hasResult, step)` (pure) returns one of: `{ kind: 'cancel' }`, `{ kind: 'shutdown' }`, `{ kind: 'limit', error }`, `{ kind: 'secret', error }`, `{ kind: 'infra', error }`, `{ kind: 'continue' }`. `classifyAbort` calls `finish` and throws or returns from this decision. The unit tests test `decideAbort`.
- `persistResult(...)` → `{ findings, specVersion, mermaidErrors }`. Sub-helpers: `importBranches` (returns the protected-path violations), `protectedFinding(bad)`, `saveSpecOutput`. The checkpoint and the evidence stay after it (helper `readEvidence(result, role)`).

### openPullRequest

- `pushAndUpsert(settings, branch, { title, draft, body: (commits) => PrBodyInput, skipEmpty })` → `{ number, url, created } | null`. It fetches, reads the commits, returns `null` when `skipEmpty` and no commits, pushes, and calls `upsertPullRequest`.
- The final comment and the label stay in a helper `announcePullRequests(...)`.
- `openPullRequest` loads the data, calls `pushAndUpsert` for the "with" repositories and the main repository, and writes the note.

### runCheck

- `parseCheckFindings(raw, emit)` (pure, except `emit`) returns the findings from `out/check.json`.
- If necessary, the exec with the time limit moves to `execCheck(...)`.

## Tests

- `apps/factory/test/activities-helpers.test.ts` (new):
  - `describeInput`: no checkpoint and no spec; all parts present (checkpoint, spec, findings, comments, problem, instruction, check, prepare, moved base). Compare with the exact old texts.
  - `decideAbort`: each reason (`stop`, `shutdown`, `time_limit`, `cost_limit`); `SecretError`; other error; no result; a normal result. A reason wins over a thrown error. Check the limit error texts.
  - `parseCheckFindings`: correct list; unknown severity becomes `blocking`; entries with no title are skipped; not an array gives no findings; not correct JSON gives a warning event and no findings.
- The existing tests (`workflow.test.ts`, `pr.test.ts`, and the others) pass with no change.
- Manual check: `pnpm typecheck`, `pnpm test`, and a script or a review that counts the lines of each function (R1).

## Out of scope

- A change of behavior, log texts, PR texts, or event types.
- A move of the activities to other files or modules.
- New integration tests of `runAgentStep` with a real runner or a real GitHub.
- Changes in `workflows.ts`, the pipeline settings, or `docs/PIPELINE.md`.
