# Spec: "Stop" or "Cancel" during the state save is lost (issue #35)

## Summary

**Problem**
- When a person clicks "Stop" or "Cancel" in the short time while the factory saves the new task state, the click has no effect on the agent run that starts next.
- The agent then runs to the end (up to one hour of agent cost), and only after that the factory stops the task and discards the result.

**Idea**
- Before a step starts, the task process saves the new state ("coding", "reviewing", ...) and then starts the agent. A click during the save only sets a flag, because no run exists yet to cancel.
- We add one more look at these flags right after the save and before the agent starts. If a person clicked "Stop", the task goes to "stopped" and waits for "Retry". If a person clicked "Cancel", the task ends.

**What the agent will do**
1. Add the check of the "Stop" and "Cancel" flags after the state save and before the agent run in `apps/factory/src/temporal/workflows.ts`, so that a click in this period stops the task before the agent starts.
2. Add workflow tests in `apps/factory/test/workflow.test.ts` that click "Stop" and "Cancel" during a slow state save and show that no agent run starts.
3. Record the rule "a click at any time stops the task before the next agent run" in `docs/DECISIONS.md`.

**Result**
- Before: a "Stop" or "Cancel" during the state save → the agent runs for up to one hour, and the result is discarded.
- After: a "Stop" or "Cancel" at any time → the task is "stopped" or "cancelled" before the next agent run starts, with no agent cost.

**No change**
- The "Stop" and "Cancel" of an agent run that already started, the "Retry" button, the dashboard, the agent containers, and the pipeline settings.

**Risks and assumptions**
- A task that is active during the deployment and that got a click during a state save can show a replay error. The project does not use Temporal version branches (see `docs/DECISIONS.md`, "Deployment of stage 3"), so we accept this rare case.

## Goal

A "Stop" or a "Cancel" signal at any time stops the task before the next agent step starts.

## Current behavior

`phase()` in `apps/factory/src/temporal/workflows.ts` runs one or more agent steps:

1. It checks `cancelRequested` and `stopRequested` at the top of the loop.
2. It calls `await setState(steps[0].state, stepName)`. `setState` runs the activity `recordState`, so the workflow waits for some time.
3. It creates a `CancellationScope`, sets `running = scope`, and starts `runAgentStep` in the scope.

The signal handlers of `stop` and `cancel` set a flag and call `running?.cancel()`. During step 2, `running` is `null`. The flag is set, but nothing is cancelled. Step 3 then starts the agent steps. They run to the end. Only after the scope ends does the workflow see the flag: it throws `TaskCancelled` or records `stopped`, and it discards the results.

```mermaid
sequenceDiagram
    participant P as Person
    participant W as Workflow
    participant A as Activities
    W->>A: recordState(coding)
    P->>W: stop signal (running is null)
    A-->>W: done
    W->>A: runAgentStep (runs up to 1 hour)
    A-->>W: result
    W->>A: recordState(stopped), result discarded
```

## Required behavior

After `setState(steps[0].state, ...)` returns, and before the workflow creates the scope and starts the agent steps, the workflow checks the flags again:

- `cancelRequested` is true: the workflow throws `TaskCancelled`. The task ends as `cancelled`, as today.
- `stopRequested` is true: the workflow goes to the next loop pass. The loop records `stopped` and waits for "Retry", as today.

Between the end of `setState` and the start of `runAgentStep` the code is synchronous (no `await`). Temporal delivers signals only at an `await`. Thus no signal can come after the new check and before `running` is set.

## Requirements

- R1. If a `stop` signal comes while the workflow waits for the `recordState` call of a step state (`spec_running`, `coding`, `reviewing`), no `runAgentStep` call starts for this step. The task then records the state `stopped`.
- R2. After R1, a `retry` signal starts the step one time. The total count of `runAgentStep` calls for the step is 1, not 2.
- R3. If a `cancel` signal comes while the workflow waits for the `recordState` call of a step state, no `runAgentStep` call starts for this step. The workflow returns `cancelled: true`, and the last recorded state is `cancelled`.
- R4. The behavior of `stop` and `cancel` during a running agent step does not change. The existing workflow tests pass with no change of their expectations.
- R5. `docs/DECISIONS.md`, section "Stop and retry", gets a line: a "Stop" or "Cancel" at any time stops the task before the next agent step starts, also during the save of the state. The section "Cancel" can point to it.
- R6. `pnpm lint` and the tests of `apps/factory` pass.

## Design

Change in `phase()` in `apps/factory/src/temporal/workflows.ts` (the `else` branch):

```ts
await setState(steps[0]!.state, stepName);
// A signal during setState finds no running scope. Check the flags before the agent starts.
if (cancelRequested) throw new TaskCancelled();
if (stopRequested) continue;
const scope = new CancellationScope();
running = scope;
```

This is the first option of the issue. The second option (create the scope and set `running` before `setState`) was not selected:

- If `setState` runs in the scope, a cancel also cancels the `recordState` activity. The state save then fails, and the workflow must handle one more error.
- If `setState` runs outside the scope, a cancelled scope rejects `scope.run()` at once. The result is the same as the first option, but with more code.

The `continue` goes to the top of the `for` loop. There `cancelRequested` is checked again and the `stopRequested` branch records `stopped` and calls `waitRetry()`. `waitRetry()` clears `stopRequested`. Thus no new state handling is necessary.

No other `await` comes between the flag check and `runAgentStep` in `phase()`. The other activities (`commitSpec`, `openPullRequest`, `loadPipeline`) are not agent steps and are out of scope.

No pipeline setting changes, so `docs/PIPELINE.md` does not change. No Temporal version branch (`patched()`) is added: `docs/ALTERNATIVES.md` rejects it, and this change keeps that decision.

## Tests

Add to `apps/factory/test/workflow.test.ts`:

- A new option of `runWorkflow`, for example `slowState?: TaskState`. The fake `recordState` pushes the state to `states` first, and then, for the first record of this state, waits for a real time (for example 500 ms). The driver waits with `waitState(slowState)` and sends the signal during this wait.
- Test "stop during the state save starts no agent step" (R1, R2): `slowState: 'coding'`. The driver waits for `coding`, sends `stop`, waits for `stopped`, and sends `retry`. Expected: `states` is `['queued', 'spec_running', 'coding', 'stopped', 'coding', 'reviewing', 'pr_ready']`, and `counts.code` is 1.
- Test "cancel during the state save starts no agent step" (R3): `slowState: 'coding'`. The driver waits for `coding` and sends `cancel`. Expected: `result.cancelled` is true, `counts.code` is undefined, and the last state is `cancelled`.
- Optional: the same stop test with `slowState: 'spec_running'`, with `counts.spec` equal to 1.
- The existing tests stay without a change (R4).

Each new test must fail with the current code: the agent step starts and `counts.code` is 2 (stop) or 1 (cancel).

## Out of scope

- Signals during the other activities (`loadPipeline`, `commitSpec`, `openPullRequest`, `recordDecision`).
- A "Stop" during the save of the result in the agent activity (issue #29 handles that).
- Temporal version branches for active workflows.
- Changes of the dashboard, the API, or the pipeline settings.
