## Summary

**Problem**
- On the board, a task that failed, stopped or was cancelled shows a stage that comes from words in the name of its step. A failed check with the name "security" or "lint" shows as "Queued". A step with the name "decode" shows as "Coding".

**Idea**
- The factory already writes each change of the task state to a history table. Before a task fails or stops, it was in a working state, for example "coding" or "reviewing".
- The factory sends this last working state with each task. The board gets the stage from this state, as it does for a running task. The step name has no effect.

**What the agent will do**
1. Add the field "last working state" to the task data in `packages/shared/src/api.ts`, so that the board can read it.
2. Read this state from the state history in the task query in `apps/factory/src/db/store.ts`, so that each task in the list and in the detail has it.
3. Move the map from state to stage into `packages/shared/src/states.ts` and use it in `apps/dashboard/src/views/BoardView.vue`. Remove the match on words in the step name.
4. Add tests for the map and for the new field.

**Result**
- Failed check "security": "Queued" → "Review & QA".
- Failed step "decode" in the review phase: "Coding" → "Review & QA".
- Failure when the factory opens the PR: "Queued" → "Review & QA".

**No change**
- The pipeline file, the workflow, the task states, the database tables and the step names. The stage of a running task. The colors of the stage bar.

**Risks and assumptions**
- A task with no state history (from before the history table) shows "Queued" when it fails, as it does now for an unknown step.
- This changes no decision of `docs/DECISIONS.md`. The issue proposes to find the step in the pipeline. The spec uses the state history, because some failures have a step name that is not in the pipeline (see Design).

## Goal

The board shows the stage of a failed, stopped or cancelled task without a dependency on the step name.

## Current behavior

- `stage()` in `apps/dashboard/src/views/BoardView.vue:124-133` uses `STAGE_OF[t.state]`. For `failed`, `stopped` and `cancelled`, `STAGE_OF` has no value. Then the function looks for the words `review`, `qa`, `code`, `fix`, `spec` in `t.step`. If no word matches, the stage is 0 ("Queued").
- `TaskDto.step` (`packages/shared/src/api.ts:13`) is the text that the workflow gives to `setState` (`apps/factory/src/temporal/workflows.ts`). It can be:
  - the step names of a phase, joined with `+`, for example `security+lint` (from `.ai-factory/pipeline.yaml`, any text);
  - the fixed texts `pipeline`, `spec`, `code` and `pr`.
- `setTaskState` in `apps/factory/src/db/store.ts:212-240` adds a row `(task_id, state, step)` to `task_state_log` for each change of state or step. The table has the index `(task_id, id)` (`apps/factory/migrations/0006_task_state_log.sql`).

## Required behavior

- `TaskDto` has the new field `stepState: TaskState | null`. It is the state of the last row in `task_state_log` of the task with a state that is not `failed`, `stopped` or `cancelled`. It is `null` if no such row exists.
- The board gets the stage of a task as follows:
  - If `STAGE_OF[t.state]` has a value, it uses this value (no change).
  - Else, if `t.stepState` is not `null` and `STAGE_OF[t.stepState]` has a value, it uses this value.
  - Else, the stage is 0.
- The board does not read `t.step` to find the stage.

## Requirements

- R1. `TaskDto` in `packages/shared/src/api.ts` has the field `stepState: TaskState | null`, with a doc comment.
- R2. `listTasks()` and `getTask()` return `stepState` equal to the state of the last `task_state_log` row (highest `id`) of the task with a state not in `failed`, `stopped`, `cancelled`.
- R3. If the task has no such row, `stepState` is `null`.
- R4. Example: log rows `queued`, `spec_running`, `spec_review`, `coding`, `reviewing`, `failed` give `stepState = 'reviewing'`.
- R5. Example: log rows `queued`, `coding`, `stopped`, `coding`, `failed`, `cancelled` give `stepState = 'coding'`.
- R6. A function `taskStage(state: TaskState, stepState: TaskState | null): number` in `packages/shared/src/states.ts` returns the stage index (0 to 5) with the rules of "Required behavior". The map `STAGE_OF` moves to this file with the same values.
- R7. `taskStage('failed', 'reviewing')` returns 4. `taskStage('stopped', 'coding')` returns 3. `taskStage('cancelled', 'spec_review')` returns 2. `taskStage('failed', 'spec_running')` returns 1. `taskStage('failed', 'queued')` returns 0. `taskStage('failed', null)` returns 0.
- R8. For each state with a value in `STAGE_OF`, `taskStage(state, x)` returns `STAGE_OF[state]` for each `x`.
- R9. `stage()` in `BoardView.vue` calls `taskStage(t.state, t.stepState)`. The file has no `step.includes(` and no other read of `t.step` to find the stage.
- R10. The result of `taskStage` does not depend on the step name: the function has no step name parameter.
- R11. `pnpm` typecheck of all packages passes, and the existing tests pass.

## Design

```mermaid
flowchart LR
  W[Workflow setState] --> S[store.setTaskState]
  S --> L[(task_state_log)]
  S --> T[(tasks)]
  T --> Q[TASK_SELECT]
  L -->|last working state| Q
  Q --> D[TaskDto.stepState]
  D --> B[BoardView stage = taskStage]
```

- Store. In `TASK_SELECT` (`apps/factory/src/db/store.ts:797`) add a lateral join:
  `left join lateral (select l.state from task_state_log l where l.task_id = t.id and l.state not in ('failed', 'stopped', 'cancelled') order by l.id desc limit 1) s on true`, and select `s.state as step_state`. Add `step_state: TaskState | null` to `TaskRow` and `stepState: r.step_state` to `toTask()`. The index `(task_id, id)` serves the query. No migration.
- Shared. In `packages/shared/src/states.ts` export `STAGE_OF` and `taskStage()`. Export them from `index.ts` if `states.ts` is not exported there already. Keep the list `STAGES` (titles) in `BoardView.vue`.
- Board. Import `taskStage` and use it in `stage()`. Remove the local `STAGE_OF` and the comment about the step.
- Other code that makes a `TaskDto` (test fixtures, mocks) gets `stepState: null` where the type check requires it.

Why not the pipeline lookup that the issue proposes:
- The workflow writes fixed step texts that are not pipeline step names: `pipeline` (load error, before a pipeline exists), `pr` (PR open error), and `code` and `spec` (round limit, spec commit), also if the project renames these steps.
- A phase of checks writes the names joined with `+`, so a lookup must split the text again.
- The state history has the real state for all these cases, and the step name has no effect.

## Tests

- `apps/factory/test/task-stage.test.ts` (new, Vitest): R6, R7, R8, R10.
- `apps/factory/test/store-pg.test.ts`: add cases for R2 to R5. Use the existing helper `set()` to write the states, then read `getTask()` and `listTasks()`. A task with only a `failed` row gives `stepState = null` (R3).
- Type check (R11): run the typecheck of `packages/shared`, `apps/factory` and `apps/dashboard`.

## Out of scope

- A change of the step names, of `TaskDto.step`, or of the text that the board shows for the step.
- A change of the stage list or the colors of the stage bar.
- Stage values for tasks from before the table `task_state_log`.
- A database migration.
