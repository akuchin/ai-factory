## Summary

**Problem**
- After the agent ends, the factory saves the result (branches, a fetch from GitHub, a diagram check) but sends no sign of life (heartbeat) to Temporal, the workflow engine. A save longer than 15 s looks like a dead worker: Temporal runs the full agent step again, and "Stop" cannot reach the run.

**Idea**
- The heartbeat continues until the job of the worker returns; only the time limit of the agent stops when the agent and the check end. The code that starts these timers is the only code that stops them, one time, at the end.

**What the agent will do**
1. Remove the stop of the timers from the runner slot code in `apps/factory/src/temporal/activities.ts`, so that it only releases the slot.
2. Split the stop of the timers in `activities.ts`: stop the time limit after the agent and the check, and stop the heartbeat one time at the end of the job, also after an error.
3. Add tests with a slow save in `apps/factory/test/activities.test.ts` and a delay option in its test helper.
4. Update `docs/ARCHITECTURE.md` and add the decision to `docs/DECISIONS.md`.

**Result**
- Slow save: the step runs again → the step ends one time with its result. "Stop" during the save: lost → received.

**No change**
- The heartbeat timeout and interval, the retry settings, the pipeline settings, the agents.

**Risks and assumptions**
- A "Stop" during the save does not cut the save; the save completes first, so no branch is half imported.
- The step time limit does not cover the save; Temporal's total timeout of the step stays the last guard.

## Goal

The heartbeat of `runAgentStep` continues until the activity returns. A slow `persistResult` does not cause a lost heartbeat and a second attempt. Only the owner of `RunControl` disposes it, one time for each run.

## Current behavior

- `runAgentStep` (`apps/factory/src/temporal/activities.ts`) calls `startControl`. `startControl` starts a heartbeat interval (2 s) and a time limit timeout (`step.maxSeconds`).
- `withRunnerSlot` calls `control.dispose()` in its `finally` (line 274). `runAgentStep` calls `control.dispose()` again after `runInSlot` (line 731). Thus `dispose()` runs two times.
- After the dispose, `runAgentStep` runs `classifyAbort`, `persistResult` (`importBranches`: `mirror.importBranch`, the network `mirror.fetch`, `mirror.changedFiles` for each repository; `saveSpecOutput` with `checkMermaid`, time limit 30 s), `store.saveCheckpoint`, and `finish`. No heartbeat is sent in this period.
- The activity has `heartbeatTimeout: '15 seconds'` (`apps/factory/src/temporal/workflows.ts`). A save longer than 15 s makes the attempt time out. Temporal starts the full step again. A cancel request ("Stop") is delivered only on a heartbeat, so it cannot reach the activity in this period.

## Required behavior

- The heartbeat interval runs from `startControl` until `runAgentStep` returns or throws.
- The time limit timer is cleared when `runInSlot` ends (the agent and the check ended). A time limit does not fire during the save.
- `withRunnerSlot` does not clear timers. It only acquires and releases the runner slot.
- `runAgentStep` clears all timers of `RunControl` exactly one time, in a `finally` that covers all code after `startControl`.

## Requirements

- R1: `withRunnerSlot` does not call any method of `RunControl` that clears a timer. Its `finally` only releases the lease.
- R2: `RunControl` has `stopTimeLimit()` (clears only the time limit timer) and `dispose()` (clears the heartbeat and, if not yet cleared, the time limit). Both are safe to call more than one time.
- R3: `runAgentStep` calls `control.stopTimeLimit()` after `runInSlot` ends, with or without an error.
- R4: `runAgentStep` calls `control.dispose()` exactly one time for each run, in a `finally` around all code from `runInSlot` to the last `finish` and `return`, also when `classifyAbort` or `persistResult` throws.
- R5: When `persistResult` takes longer than the heartbeat interval, the activity sends heartbeats during `persistResult`. The longest gap between two heartbeats of one run stays below the heartbeat timeout (15 s).
- R6: When `persistResult` takes longer than `step.maxSeconds`, the run ends with the outcome of the agent (for example `succeeded`), not with a time limit error.
- R7: After `runAgentStep` returns or throws, the activity sends no more heartbeats.
- R8: All existing tests in `apps/factory/test/` pass.

## Design

```mermaid
sequenceDiagram
    participant W as runAgentStep
    participant C as RunControl
    participant S as withRunnerSlot
    participant P as persistResult
    W->>C: startControl (heartbeat + time limit)
    W->>S: runInSlot
    S-->>W: agent and check end, slot released
    W->>C: stopTimeLimit
    W->>P: classifyAbort, persistResult, checkpoint, finish
    Note over C: heartbeat continues every 2 s
    P-->>W: saved
    W->>C: dispose (finally, one time)
```

- `RunControl` in `activities.ts`: add `stopTimeLimit(): void`. Keep `dispose(): void`; it calls `clearInterval(heartbeat)` and `clearTimeout(timeLimit)`. `clearTimeout` and `clearInterval` are safe to repeat, so R2 needs no extra flag. Update the doc comments.
- `withRunnerSlot`: remove `control.dispose()`. Update the doc comment ("releases the slot, also after an error").
- `runAgentStep`: after `const control = startControl(...)`, wrap the rest of the body in `try { ... } finally { control.dispose(); }`. In the inner `try/catch` around `runInSlot`, replace the `finally { control.dispose(); }` with `finally { control.stopTimeLimit(); }`.
- The listener on `ctx.cancellationSignal` stays. A "Stop" during the save sets the stop reason, but no code after `classifyAbort` reads it. The save completes and the activity returns. This is as before for a run that ended.
- Test helper `activities-env.ts`: add an option, for example `saveDelayMs`, that wraps the `GitMirror` (or the memory store method that `saveSpecOutput` uses) so that one call of the save waits this time. Count the heartbeats with `env.on('heartbeat', ...)` of `MockActivityEnvironment`, with a time stamp for each.
- Docs: in `docs/ARCHITECTURE.md` (lines near 259), write that the heartbeat is sent every 2 seconds until the activity returns, also during the save of the result. Add a decision in `docs/DECISIONS.md`: "The heartbeat continues until the activity returns. The time limit of the step covers only the agent and the check." `docs/PIPELINE.md` does not change, because no pipeline setting changes.

## Tests

In `apps/factory/test/activities.test.ts`:

- T1 (R5): a spec step (or a code step with `GitEditAgent` and a Docker-like runner) with a save delay of about 5 s. Record the heartbeat times. Expect at least two heartbeats after the agent ended and before the activity returned, and no gap of 15 s or more. Expect one run in the store and outcome `succeeded`.
- T2 (R6): the same slow save with `maxSeconds: 1`. Expect outcome `succeeded` and no "time limit" error.
- T3 (R7, R4): after the activity returns, wait for more than one heartbeat interval. Expect no new heartbeat. Do the same for a run where `persistResult` throws (the delay wrapper throws): the activity throws and no heartbeat follows.
- T4 (R1): a scripted agent that waits until abort with `maxSeconds: 1` still gives `failed` with a time limit error (the time limit still works during the agent). The existing test R4 covers this; keep it.
- R8: run `pnpm test` (or the test command of `apps/factory`) and the linter.

A real second attempt by Temporal is not tested. `MockActivityEnvironment` has no heartbeat timeout. T1 shows the cause: the gap between heartbeats stays below the timeout.

## Out of scope

- An abort of `persistResult` in the middle on "Stop".
- A change of the heartbeat interval, the heartbeat timeout, or the retry settings.
- A protection against a second import of the branches when a retry occurs for another reason.
- The heartbeat while the runner pool waits for a slot (it already works).
