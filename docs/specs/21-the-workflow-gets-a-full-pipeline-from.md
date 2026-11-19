## Summary

**Problem**
- A task saved before a pipeline setting existed has no value for it, so each reader of the setting adds its own fallback to the old value. A forgotten fallback can break the replay of an old task.

**Idea**
- One pure function fills each missing value of a saved pipeline from the fixed table of old values. The workflow (the Temporal process of a task) calls it once after it reads the pipeline, and a replay gives the same result. The agent step (the activity that runs one agent) fills a missing model level the same way, because a retry of an old activity reads its old input.

**What the agent will do**
1. Add the full pipeline type, the full step type, and the two fill functions in `packages/shared/src/pipeline.ts`, so that one file has the old-value rules.
2. Call the fill function in `apps/factory/src/temporal/workflows.ts` and remove the ten local fallbacks there.
3. Fill the step at the start of `apps/factory/src/temporal/agent-step.ts`, and remove the model fallback from the two agents.
4. Add tests, and tell about the function in `docs/ARCHITECTURE.md` and `docs/DECISIONS.md`.

**Result**
- Before: each reader of an old setting has its own fallback. After: one function gives a full pipeline; the behavior of old and new tasks stays the same.

**No change**
- The table of old values, the pipeline settings and defaults, the pipeline loader, the stored data, and the dashboard.

**Risks and assumptions**
- An old epic setting with no automatic split value keeps "no split", as now, not the "split" value of the old table.
- The dashboard keeps its own display fallbacks, because it is not in the files of this story.

## Goal

The workflow and the agent step get the pipeline and the step with all values set. The rules for old saved pipelines are in one file: `packages/shared/src/pipeline.ts`.

## Current behavior

- `Pipeline` has optional fields for old tasks: `triage`, `plan`, `epic`, `questionTimeoutMinutes`, `maxPrRounds`, `prClosedDays`. `PipelineStep.model` is typed as required, but a step of a task from before the model levels has no `model`.
- The first epic version (commit f6d450e) saved `epic` with only `maxParallelStories`, `storySpecApproval`, `maxConflictRounds`. Thus a saved `epic` can have no `storyPr` and no `autoSplit`.
- `apps/factory/src/temporal/workflows.ts` adds `?? LEGACY_PIPELINE.<key>` at the lines 340, 367, 410, 429, 482, 484, 487, 597, 747, 748.
- Line 486 reads `pipeline.epic?.autoSplit`. With no `epic` or no `autoSplit`, the task does not split. `LEGACY_PIPELINE.epic.autoSplit` is `true`, but no code reads it for this decision.
- `temporal/agent-step.ts:194`, `agent/container-agent.ts:435`, and `agent/simulated.ts:196` add `?? LEGACY_PIPELINE.model`.
- `loadTaskPipeline()` in the workflow returns the result of the activity `loadPipeline` with no change.

## Required behavior

- The workflow resolves the pipeline once, in `loadTaskPipeline()`, and all workflow code after that uses `ResolvedPipeline`.
- The activity `runAgentStep` resolves its step at the start. An activity that Temporal retries after a deploy reads its old input, which can have a step with no `model`.
- The values that the factory uses for each task, old or new, are the same as now.

```mermaid
flowchart LR
  A["activity loadPipeline<br/>(saved Pipeline, no change)"] --> B["workflow: resolvePipeline()"]
  B --> C["ResolvedPipeline<br/>used by all workflow code"]
  C --> D["StepInput.step: ResolvedStep"]
  D --> E["activity runAgentStep:<br/>resolveStep() for old inputs"]
  E --> F["agent reads step.model"]
```

## Requirements

- R1. `packages/shared/src/pipeline.ts` exports the type `ResolvedStep` (a `PipelineStep` with a required `model`) and the type `ResolvedPipeline`. In `ResolvedPipeline`, `spec`, `code`, `triage`, `plan` are `ResolvedStep`, `checks` is `ResolvedStep[]`, and `triage`, `plan`, `epic` (a full `EpicSettings`), `questionTimeoutMinutes`, `maxPrRounds`, `prClosedDays` are required.
- R2. `PipelineStep.model` becomes optional (`model?: ModelTier`), because a saved step of an old task can have no value. The pipeline loader still sets it for each new step.
- R3. `resolveStep(s: PipelineStep): ResolvedStep` returns `s` with `model` set to `LEGACY_PIPELINE.model` if it is missing. Other fields do not change.
- R4. `resolvePipeline(p: Pipeline): ResolvedPipeline` is pure and does not change `p`. It sets:
  - `spec`, `code`, and each item of `checks` with `resolveStep()`.
  - `triage` to `p.triage` or `LEGACY_PIPELINE.triage(p.code.agent)`, then `resolveStep()`.
  - `plan` to `p.plan` or `LEGACY_PIPELINE.plan(p.spec.agent)`, then `resolveStep()`.
  - `epic`: each missing field of `p.epic` (or all fields if `p.epic` is missing) from `LEGACY_PIPELINE.epic`, except `autoSplit`: a missing `autoSplit` becomes `false`. A comment tells why: the workflow did not split such a task before.
  - `questionTimeoutMinutes`, `maxPrRounds`, `prClosedDays` from `LEGACY_PIPELINE` if missing.
  - All other fields are copied with no change.
- R5. A full pipeline (each field set) gives a result that is deep-equal to the input.
- R6. `loadTaskPipeline()` in `workflows.ts` returns `resolvePipeline(loaded.pipeline)` and has the type `Promise<ResolvedPipeline>`. Each function of the workflow that gets a pipeline or a step uses `ResolvedPipeline` or `ResolvedStep` (for example `specStage`, `triagePrRound`, `followPr`, `nextPrRound`, `runEpic`, `phase`, `runOne`, `planPipeline`).
- R7. `workflows.ts` has no `LEGACY_PIPELINE` and no `?? LEGACY_PIPELINE.` The line 486 reads `pipeline.epic.autoSplit`, with no `?.`.
- R8. The activity `loadPipeline` (`temporal/task.ts`) does not call `resolvePipeline()` and its result does not change.
- R9. `StepInput.step` in `temporal/deps.ts` has the type `ResolvedStep`. `runAgentStep` in `temporal/agent-step.ts` calls `resolveStep(input.step)` at the start and uses only the resolved step after that, also in the input to the agent. A comment tells why: a retry of an activity that an old workflow scheduled reads the old input with no `model`.
- R10. `agent/container-agent.ts` and `agent/simulated.ts` read `input.step.model` with no fallback.
- R11. In `apps/factory/src` and `packages/shared/src`, `LEGACY_PIPELINE` is used only in `packages/shared/src/pipeline.ts` and in the SQL default in `db/store.ts` (`LEGACY_PIPELINE.prClosedDays`).
- R12. The values of `LEGACY_PIPELINE` do not change. No `patched()` is added.
- R13. The comments of `Pipeline.triage` and `Pipeline.plan` tell that `resolvePipeline()` sets the value, not that the workflow uses `LEGACY_PIPELINE.triage()` or `.plan()`. The comment in `workflows.ts` near the triage ("A task from before the triage...") is removed or corrected.
- R14. `docs/ARCHITECTURE.md` tells that the workflow resolves the saved pipeline with `resolvePipeline()` and the agent step resolves its step with `resolveStep()`. `docs/DECISIONS.md` records the decision in the section "Configuration defaults and layers", next to the `LEGACY_PIPELINE` item.
- R15. The type check, the lint, and the tests pass.

## Design

`packages/shared/src/pipeline.ts`:

```ts
export type ResolvedStep = PipelineStep & { model: ModelTier };

export interface ResolvedPipeline
  extends Omit<Pipeline, 'spec' | 'code' | 'checks' | 'triage' | 'plan' | 'epic'
    | 'questionTimeoutMinutes' | 'maxPrRounds' | 'prClosedDays'> {
  spec: ResolvedStep;
  code: ResolvedStep;
  checks: ResolvedStep[];
  triage: ResolvedStep;
  plan: ResolvedStep;
  epic: EpicSettings;
  questionTimeoutMinutes: number;
  maxPrRounds: number;
  prClosedDays: number;
}

export const resolveStep = (s: PipelineStep): ResolvedStep => ({ ...s, model: s.model ?? LEGACY_PIPELINE.model });

export function resolvePipeline(p: Pipeline): ResolvedPipeline { ... }
```

- `Pipeline.epic` gets the type `Partial<EpicSettings>`, because the first epic version saved only some fields. `pipeline/schema.ts` and `pipeline/load.ts` still produce a full `EpicSettings`, which fits this type.
- The workflow is deterministic code. `resolvePipeline()` uses no clock, no random value, and no I/O, so a replay of an old history gives the same `ResolvedPipeline`. The activity result in the history does not change, so no `patched()` is necessary.
- On a replay, the new workflow code sends a `StepInput` that has `model` in the step. Temporal does not compare the activity input with the history on replay, so this does not cause a non-determinism error.
- An activity that an old workflow version scheduled before the deploy can retry on a new worker with the old input. `resolveStep()` at the start of `runAgentStep` covers this case. This is the only fallback outside `resolvePipeline()`, and it also uses a function of `pipeline.ts`.
- The workflow test `runAgentStep` mock and other tests that build a `StepInput` can need a `model` in the step to pass the type check.

## Tests

- New file `apps/factory/test/resolve-pipeline.test.ts` (the tests of the factory run with Vitest; `packages/shared` has no tests):
  - A pipeline with no `triage`: `triage` deep-equals `LEGACY_PIPELINE.triage(code.agent)`.
  - A pipeline with no `plan`: `plan` deep-equals `LEGACY_PIPELINE.plan(spec.agent)`.
  - A pipeline with no `epic`: `epic` deep-equals `{ ...LEGACY_PIPELINE.epic, autoSplit: false }`.
  - A pipeline with the first epic version (`maxParallelStories`, `storySpecApproval`, `maxConflictRounds` only): the three values stay, `storyPr` is `LEGACY_PIPELINE.epic.storyPr`, `autoSplit` is `false`.
  - A pipeline with no `questionTimeoutMinutes`, no `maxPrRounds`, no `prClosedDays`: each value is the `LEGACY_PIPELINE` value.
  - Steps with no `model` in `spec`, `code`, `checks`, `triage`, `plan`: each gets `LEGACY_PIPELINE.model`.
  - A full pipeline: the result deep-equals the input, and the input object does not change.
  - `resolveStep()` keeps a set `model` and fills a missing one.
- `apps/factory/test/workflow.test.ts`: a new test runs a task with a saved pipeline that has no `triage`, `plan`, `epic`, `maxPrRounds`, `prClosedDays`, `questionTimeoutMinutes`, and no step `model`. It checks:
  - The task goes through spec, code, checks, and PR as now, and does not run the plan step (no automatic split).
  - Each `StepInput.step` that the activity mock gets has `model` equal to `LEGACY_PIPELINE.model`.
  - A PR round with a "Request changes" review runs a triage step with the values of `LEGACY_PIPELINE.triage(code.agent)` (name `triage`, model `light`).
- An agent-step test (`apps/factory/test/activities.test.ts` or the current test of `runAgentStep`): a `StepInput` with a step with no `model` starts a run with the model of `LEGACY_PIPELINE.model`.
- The current tests pass with no change to their expected values.

## Out of scope

- The move of the domain types to `domain/` (story `domain-module`).
- The step result types and the step input types for each role (story `step-result-types`).
- The dashboard (`apps/dashboard`): it keeps `?? LEGACY_PIPELINE.<key>` for the display of old tasks.
- `maxSpecChanges`: the type requires it and the workflow reads it with no fallback now. This does not change.
- The pipeline settings (`pipeline/schema.ts`, `factory.defaults.yaml`), the limits in `workflows.ts`, and `docs/PIPELINE.md` (it does not name the fallback).
- The SQL default in `db/store.ts` that uses `LEGACY_PIPELINE.prClosedDays`.
