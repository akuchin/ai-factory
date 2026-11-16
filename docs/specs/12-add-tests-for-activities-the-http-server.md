## Summary

**Problem**
- The step runner (it starts the agent and saves the result), the dashboard API, and the database code have almost no tests. A break in them is not found by the normal test run.

**Idea**
- The step runner tests use the real code with the simulated agent, a database fake in memory, and a local Git repository instead of GitHub. Each test causes one end of a run (success, a limit, a stop, an error) and checks the saved result.
- The API tests call each route in memory. The database tests use a real PostgreSQL: a given test database or a new container. With neither, they skip with a clear message.

**What the agent will do**
1. Add a test helper and the step runner tests in `apps/factory/test/`, so that each end of a run has a test.
2. Extend `apps/factory/test/http.test.ts` with the routes and error answers that have no test.
3. Add a PostgreSQL helper and the database tests in `apps/factory/test/`, and the container library as a development dependency.
4. Record the test database decision in `docs/DECISIONS.md` and the rejected options in `docs/ALTERNATIVES.md`.

**Result**: a break in these modules shows only in a manual run → the normal test run shows it.

**No change**: the behavior of the factory, the gate tests in `.ai-factory/`, the pipeline settings, the existing tests.

**Risks and assumptions**
- The agent container has no Docker, so the database tests skip there. They run on a machine with Docker or with the local database.

## Goal

Add automatic tests for `apps/factory/src/temporal/activities.ts`, `apps/factory/src/http/server.ts`, and `apps/factory/src/db/store.ts`. The tests find a regression in the run outcomes, the HTTP answers, and the SQL of the store.

## Current behavior

- `apps/factory/test/workflow.test.ts` replaces all activities with stubs. `apps/factory/test/activities-helpers.test.ts` tests only the pure helpers (`describeInput`, `decideAbort`, `parseCheckFindings`). No test calls `runAgentStep` of `createActivities`.
- The gate tests in `.ai-factory/gates/` use the real activities, but only for five workflow invariants. A person owns them. A normal test must not depend on them.
- `apps/factory/test/http.test.ts` covers the 400 for a bad task ID, the 404 for an unknown task, the comment IDs and body, the approved version, the problem decision, and one 409. It has no test for: `/api/health`, `/api/config`, `/api/tasks`, `/api/tasks/:id/state`, a successful `stop` / `retry` / `cancel` with the signal, the 409 of `stop` / `retry` / `cancel`, the 409 of the comment `DELETE` and `resolve`, `/api/runs/:runId/events` 404, `/api/reports/flow` 400, `/api/runners`, `/api/repositories`, `/api/repositories/recheck`, the 404 of an unknown `/api/` path, and the 500 of the error handler.
- `apps/factory/test/store.test.ts` uses a fake `pg.Pool`. It checks the SQL text and the transaction calls. It does not run the SQL. Thus `setTaskState`, `ensureTask`, and `finishRun` have no test of their effect on the data.

## Required behavior

- `pnpm -r test` runs the new tests. All pass on a machine with Docker or with `FACTORY_TEST_DATABASE_URL`.
- With no Docker and no `FACTORY_TEST_DATABASE_URL`, only the PostgreSQL tests skip, with a message that tells how to run them. All other new tests run and pass. `.ai-factory/check.sh` passes.
- No file in `apps/factory/src/` changes, except a small export that a test needs. Such a change must not change the behavior.

## Requirements

### Activities

R1. A new file `apps/factory/test/activities.test.ts` calls `createActivities(deps).runAgentStep(input)` inside `MockActivityEnvironment` of `@temporalio/testing`. The test deps are: a config from `loadConfig` with a temporary `dataDir`, an in-memory test `Store`, a stub `GitHubClient` with `write: false`, a real `GitMirror` with a local bare Git repository as origin, a `RunnerPool` with a `SimulatedRunner`, and the agents of the test.

R2. The test `Store` is a fake with a `Proxy`. A Store method that the fake does not have makes the test fail with a message that names the method. The fake records each run (`startRun`, `finishRun`), each spec (`saveSpec`), each comment, each problem, and each checkpoint, so that a test can read them.

R3. Success: a code step with `SimulatedAgent` gives the outcome `succeeded`. The run in the store has the state `succeeded`, and the run log ends with a `run.finished` event.

R4. Time limit: a step with `maxSeconds: 1` and an agent that runs longer gives the outcome `failed` with an error that names the time limit. The activity does not throw. The run has the state `failed`.

R5. Cost limit: an agent that emits a `usage` event with a cost above `maxCostUsd` gives the outcome `failed` with an error that names the cost limit. The run has the state `failed`. The step result has no spec version and no checkpoint.

R6. Stop: a cancel of the activity environment with `cancelRequested: true` during the run makes the activity throw `CancelledFailure`. The run has the state `cancelled`.

R7. Worker shutdown: a cancel of the activity environment with no `cancelRequested` during the run makes the activity throw a retryable `ApplicationFailure` with the type `WorkerShutdown`. The run has the state `interrupted`.

R8. `SecretError`: a step whose `secrets` list names a secret that `factory.yaml` does not define gives the outcome `failed` with the error of the secret. The activity does not throw. The run has the state `failed`.

R9. Infrastructure error: a runner whose `start` throws makes the activity throw this error, so that Temporal repeats the step. The run has the state `failed`.

R10. Failed check: a code step with a `check` and the issue marker `sim:check` in round 0 gives `checkFailed: true` and a blocking finding of the check.

R11. Protected paths: a code agent that returns a branch bundle with a change in `.ai-factory/` or in `.github/workflows/` gives a blocking finding that names the changed file. The finding is in the step result and in the saved run.

R12. Mermaid errors: a spec step with the issue marker `sim:mermaid` saves spec version 1 with one or more Mermaid errors. The step result has `specVersion: 1` and a `mermaidErrors` count above 0.

### HTTP

R13. `apps/factory/test/http.test.ts` calls each route of `buildHttpApp` with `app.inject()`. For each route, one test checks a correct request (status 200 and the main fields of the answer).

R14. Tests check each 400, 404, and 409 answer of `server.ts` that has no test now (see "Current behavior"). Each answer has a JSON body with a string `error`.

R15. A successful `stop`, `retry`, and `cancel` sends the matching Temporal signal one time. A 409 sends no signal.

R16. A route whose store method throws gives 500 with the error text in `error`.

R17. A path under `/api/` that does not exist gives 404 with `{ "error": "Not found." }` when the dashboard folder exists. The test uses a temporary folder with an `index.html`.

### Store

R18. A new helper `apps/factory/test/helpers/postgres.ts` gives a `Store` on a new, empty database with all migrations applied (`migrate` of `src/db/migrations.ts`). It drops the database after the test file.
- With `FACTORY_TEST_DATABASE_URL`, it connects to this server and creates a database with a random name in it.
- Else, if Docker is available, it starts `postgres:17.6` (the version of `compose.yaml`) with `@testcontainers/postgresql`.
- Else, the test file skips with the message: "No PostgreSQL for the store tests. Set FACTORY_TEST_DATABASE_URL or start Docker."

R19. `setTaskState`: two calls with the same state and step add one row to `task_state_log`. A call with a different step adds a second row. A call with `final: true` sets `finished_at`. A second call with `final: true` keeps the first `finished_at`. A call with `final: false` sets `finished_at` to null.

R20. `ensureTask`: the first call creates a task with the state `queued` and gives `workflowStarted: false`. A second call for the same repository and issue gives the same ID and changes the title. The second call uses no sequence value: the next new task gets the ID of the first task plus 1.

R21. `finishRun`: the call saves the state, the summary, the findings, the usage, and the evidence of the run, and adds the cost, the time, and the tokens to the task. An empty `model` keeps the model of `startRun`. A second call for the same run changes nothing, and the task totals stay the same.

R22. The tests do not use the database of the factory itself. Each test file uses its own database.

### Documents

R23. `docs/DECISIONS.md` gets a short section "Tests of the store" with the rules of R18 and the reason. `docs/ALTERNATIVES.md` gets the approaches that were not selected (see "Design").

## Design

### Test helper for the activities

`apps/factory/test/helpers/activities-env.ts` exports one function, for example `activityEnv(opts)`. It gives `{ activities, store, runner, env, issue, cleanup }`.

```mermaid
flowchart LR
  T[test] --> MAE[MockActivityEnvironment]
  MAE --> A[runAgentStep]
  A --> S[(test Store)]
  A --> G[stub GitHubClient]
  A --> M[GitMirror]
  M --> O[(local bare origin)]
  A --> P[RunnerPool]
  P --> R[SimulatedRunner]
  A --> AG[test agents]
```

- The config: a temporary `factory.yaml` with one repository and the `simulated` runner, read with `loadConfig`. This follows `.ai-factory/gates/harness.ts`. Do not import from `.ai-factory/`: the normal tests must not depend on files that only a person changes.
- The origin: `git init --bare` in a temporary folder, with one commit on `main`. The stub `GitHubClient.defaultBranchReader` reads files from this commit. `issueSnapshot` gives the issue of the test, with the `sim:` markers.
- The agents: `SimulatedAgent(0)` for the normal cases. A small `ScriptedAgent` in the helper for the limits and the slow runs: it waits, emits events, and returns a result from a function of the test. A small `GitEditAgent` for R11: it clones the bundle of the input, commits a change in `.ai-factory/x`, and returns a new bundle. The code agent can copy the approach of `.ai-factory/gates/harness.ts`.
- The `StepInput` comes from `defaultPipeline()` of `packages/shared`, with changes to `maxSeconds`, `maxCostUsd`, `secrets`, `agent`, and `check` per test.
- For R6 and R7, the test calls `env.cancel()` after the agent emits its first event. `MockActivityEnvironment.cancel(reason, details)` sets `cancellationDetails`; `startControl` reads `cancelRequested` from it.
- For R9, the helper accepts a runner. The test gives a `SimulatedRunner` subclass whose `start` throws `new Error('runner down')`.
- `cleanup` removes the temporary folders. Each test calls it in `afterEach`.

### HTTP tests

Extend the existing `setup()` of `http.test.ts`. Add the store methods that the new routes need, and an option for the `dashboardDir`. Use the existing `signals` list for R15.

### PostgreSQL helper

- `@testcontainers/postgresql` is a new `devDependency` of `apps/factory`. It is the official Testcontainers module. It only runs in tests.
- The helper first tests Docker with a short call (for example `getContainerRuntimeClient()` of `testcontainers`, in a `try`). The test file uses `describe.skipIf(!pg.available)` with the message of R18, as `docker-agent.test.ts` does.
- One container for each test file (`beforeAll`). The `vitest.config.ts` already allows 180 s for hooks.
- The Store from the helper uses `new Store(new pg.Pool({ connectionString }))`. `afterAll` closes the store, drops the database, and stops the container.
- `Store.notify` sends `pg_notify`. It needs no listener, so it works with no change.

### Not selected

These go to `docs/ALTERNATIVES.md`:
- PGlite (PostgreSQL in WASM). Not selected again: `docs/ALTERNATIVES.md` rejects it for the gate tests. Here it would also need a socket server for `pg.Pool` and the migration tool, with one connection only. The issue asks for a real PostgreSQL.
- Only the compose database. Not selected: a developer must start the full environment for the tests, and the tests could touch the factory data. It stays possible with `FACTORY_TEST_DATABASE_URL`.
- A fail instead of a skip when there is no PostgreSQL. Not selected: the agent container has no Docker, so `.ai-factory/check.sh` would fail on each task.
- The gate harness in the normal tests. Not selected: only a person changes `.ai-factory/`, and the gate harness has a different purpose.

## Tests

- `apps/factory/test/activities.test.ts`: R3 to R12, one `it` for each.
- `apps/factory/test/http.test.ts`: R13 to R17.
- `apps/factory/test/store-pg.test.ts`: R19 to R21. The code agent runs them in its container only if Docker or `FACTORY_TEST_DATABASE_URL` exists. Else it reports in the summary that the store tests skipped.
- The run of `.ai-factory/check.sh` passes.
- Each test names its requirement ID in the test name, as `http.test.ts` does now.

## Out of scope

- Refactoring of `runAgentStep` or `ContainerAgent.run`.
- Tests of `openPullRequest`, `commitSpec`, and the other activities, except where a case above needs them.
- A change of the gate tests or of `.ai-factory/`.
- Docker for the runs of the factory repository (`docker: true` in `factory.yaml`). A person can set it later, so that the store tests also run in the factory.
- Tests of the live streams `/api/stream` and `/api/runs/:runId/events` beyond the 404.
