## Summary

**Problem**
- The result of an agent step is one record with optional fields for all step roles (spec, plan, code, triage, review, qa). The workflow (the Temporal process of a task) reads them with local fallback values, and the compiler cannot see a read of a field that the role never sets.
- The step input has the same problem: the workflow builds it with one conditional part for each role.

**Idea**
- Each role group gets its own record type with only its fields. The stored data does not change: the type is not saved, the workflow knows the role from the step that it starts.
- Small pure functions build the input for each role and read the result for each role. The fallback values for old or failed results are in these read functions, in one place, so the workflow reads plain values.

**What the agent will do**
1. Change the step result and the step input in `apps/factory/src/temporal/deps.ts` to one common part plus one part for each role group.
2. Add `apps/factory/src/temporal/step-roles.ts` with the input builders, the result readers with the old fallback values, and the role checks that the activity uses.
3. Change the activity code (`agent-step.ts`, `agent-input.ts`, `run-control.ts`) to make and read the new types.
4. Add one typed run function for each role in `apps/factory/src/temporal/workflows.ts`, and remove the fallbacks and the conditional parts there.
5. Add tests that compare the stored values of each role with fixed values from before the change, and describe the types in `docs/ARCHITECTURE.md` and `docs/DECISIONS.md`.

**Result**
- Before: a wrong read of a role field compiles, and the fallbacks are in many lines of the workflow. After: the compiler rejects it, and the fallbacks are in one file.
- The behavior of the factory, the stored values, and the replay of running tasks do not change.

**No change**
- The input of the agents (the files in the container), the database, the pipeline settings, and the dashboard.

**Risks and assumptions**
- Old stored values can miss the fields, so the stored types keep them optional. Only the read functions give the required values.
- The activity cannot see the role in the type, so it uses small role checks on the step role.

## Goal

Each step role has its own step result type and step input type. The compiler finds a read of a field that the role does not set. The JSON of the stored values does not change.

## Current behavior

- `StepResult` in `apps/factory/src/temporal/deps.ts` is one interface. `checkFailed`, `specVersion`, `mermaidErrors`, `openQuestions`, `prRoute`, `planStories` are optional for all roles.
- `StepInput` is one interface. `prReview`, `specMode`, `instruction`, `check` are optional for all roles.
- `phase()` in `workflows.ts` makes the input with conditional spreads by `s.role` (lines 241-249).
- The workflow reads the result fields with `r.specVersion ?? 0`, `r.mermaidErrors ?? 0` (two times), `r.openQuestions ?? 0`, `r.prRoute ?? 'code'`, `split.planStories ?? 1`, and `code.checkFailed` as a truthy value.
- `runAgentStep()` in `agent-step.ts` makes the result with conditional spreads and `undefined` values. `agent-input.ts` reads `input.specMode`, `input.check`, `input.prReview`, `input.instruction` with no role check of the type.

The JSON that the workflow gives to the activity now, for each role (`prRound` only when it is not 0):

| Role | Fields after `taskId`, `step`, `round`, `prRound`, `findings` |
|---|---|
| spec | `specMode` (`'new'` when not given). `findings` is `[]`. |
| plan | `specMode`, and `instruction` only when it is not empty. `findings` is `[]`. |
| code | `instruction` (`null` when not given), `check` (`null` when not given), and `prReview: true` only when it is true. `findings` from the workflow, or `[]`. |
| triage, review, qa | none. `findings` is `[]`. |

The JSON that the activity gives back: `step`, `outcome`, `summary`, `findings`, `error` (missing when undefined), and:

| Role | Fields |
|---|---|
| spec | `specVersion`, `mermaidErrors`, `openQuestions` (number or `null`), only when a spec version was saved. |
| plan | the same as spec, and `planStories` when the agent gave a plan. |
| code | `checkFailed` only when the check ran. |
| triage | `prRoute` only when the triage was saved. |
| review, qa | none. |

A failed, stopped, or timed out run (`run-control.ts`) gives only the common fields.

## Required behavior

- The types show the tables above. A field of one role is not in the type of another role.
- The workflow knows the role from the step that it starts, and uses a typed run function for it.
- The JSON of each input and each result is the same as in the tables above. No new field is stored.

## Requirements

- **R1** `deps.ts` exports `StepResult` as a union of `SpecStepResult`, `PlanStepResult`, `CodeStepResult`, `TriageStepResult`, and `CheckStepResult` (review and qa). All have the common part (`step`, `outcome`, `summary`, `findings`, `error?`). `SpecStepResult` adds `specVersion?`, `mermaidErrors?`, `openQuestions?`. `PlanStepResult` adds `planStories?` to the spec part. `CodeStepResult` adds `checkFailed?`. `TriageStepResult` adds `prRoute?`. The role fields stay optional, because an old or a failed result can miss them. A read of `r.specVersion` on a value of type `StepResult` does not compile.
- **R2** `deps.ts` exports `StepInput` as a union of `SpecStepInput` (`specMode?`), `PlanStepInput` (`specMode?`, `instruction?: string`), `CodeStepInput` (`instruction?: string | null`, `check?: PipelineCheck | null`, `prReview?: boolean`), and `BaseStepInput` (triage, review, qa). All have `taskId`, `step`, `round`, `prRound?`, `findings`. The optional marks stay as now, because the history of old tasks can miss these fields. A read of `input.check` on a value of type `StepInput` does not compile. The comments on the fields that tell the meaning of `null`, of 0, and of one story stay, on the new place of the field.
- **R3** The new file `temporal/step-roles.ts` imports only types (from `@ai-factory/shared` and `./deps`), so that the workflow bundle can import it. It has:
  - the input builders `specInput()`, `planInput()`, `codeInput()`, `baseInput()`. Each gives the JSON of its row in the input table, with the same key sequence as now.
  - the result readers `readSpec()`, `readPlan()`, `readCode()`, `readTriage()`. They give `specVersion` (missing: 0), `mermaidErrors` (missing: 0), `openQuestions` (missing: `null`), `planStories` (missing: 1), `checkFailed` (missing: `false`), `prRoute` (missing: `'code'`). One comment tells why: an old stored result or a failed run has no role fields, and these values are the values that the workflow used before.
  - the role checks `isSpecInput()` (spec or plan), `isPlanInput()`, `isCodeInput()` that narrow `StepInput` by `input.step.role`.
- **R4** `phase()` in `workflows.ts` makes the input of each step with one call of the builder for the role of the step. `phase()` has no conditional spread by role.
- **R5** `workflows.ts` has `runSpec()` (spec or plan step in the spec review), `runPlan()` (the split check), `runCode()`, and `runTriage()` on top of `runOne()`. Each gives the value of its reader. The review and qa phase keeps `phase(pipeline.checks)` with the common part. `specStage()` and `runEpic()` take the typed value of `runSpec()` or `runPlan()` as `first`.
- **R6** `workflows.ts` has no `?? 0`, `?? 1`, or `?? 'code'` on a field of a step result. The timed review condition uses `openQuestions !== null && openQuestions > 0`, which gives the same result as `(openQuestions ?? 0) > 0`.
- **R7** `runAgentStep()` in `agent-step.ts` makes the result with one function for each role group, chosen by `step.role`. `agent-step.ts` and `agent-input.ts` read `specMode`, `instruction`, `check`, `prReview` only after a role check of R3. The fallbacks of the activity for old inputs (`specMode ?? 'new'`, `check ?? null`, `instruction ?? null`) stay. `run-control.ts` gives the common part.
- **R8** For each role, the JSON of the input and the result is equal to the fixed JSON of the tables in "Current behavior". This includes: `prRound` missing when 0, plan `instruction` missing when empty, code `prReview` missing when false, `error` and `checkFailed` missing when undefined.
- **R9** The existing tests in `test/workflow.test.ts` and `test/epic-workflow.test.ts` pass with no change of the expected values. Only their type annotations can change.
- **R10** `docs/ARCHITECTURE.md` (section "One agent run") tells about the step types for each role, the builders, and the readers. `docs/DECISIONS.md` records the decision: types by role, no stored role field, the fallbacks in the readers.
- **R11** `pnpm` type check, lint, and tests pass.

## Design

```mermaid
flowchart LR
  W[workflow: runSpec, runPlan, runCode, runTriage] --> P[phase]
  P --> B[input builder for the role]
  B --> H[(Temporal history: same JSON)]
  H --> A[runAgentStep]
  A --> C[role check of the input]
  A --> R[result for the role]
  R --> H
  H --> D[reader for the role: old fallback values]
  D --> W
```

Types in `deps.ts` (sketch):

```ts
interface StepResultBase { step: string; outcome: RunOutcome; summary: string; findings: Finding[]; error?: string }
export interface SpecStepResult extends StepResultBase { specVersion?: number; mermaidErrors?: number; openQuestions?: number | null }
export interface PlanStepResult extends SpecStepResult { planStories?: number }
export interface CodeStepResult extends StepResultBase { checkFailed?: boolean }
export interface TriageStepResult extends StepResultBase { prRoute?: PrRoute }
export type CheckStepResult = StepResultBase;
export type StepResult = SpecStepResult | PlanStepResult | CodeStepResult | TriageStepResult | CheckStepResult;
```

The readers give the "read" types, for example `SpecRun = StepResultBase & { specVersion: number; mermaidErrors: number; openQuestions: number | null }`. The workflow types `first` of `specStage()` as `SpecRun | null`; a `PlanRun` is also a `SpecRun`.

There is no discriminant field in the stored values (R8), so the typed run functions narrow the value of `runOne()` with one type assertion each, for example `readSpec(r as SpecStepResult)`. The step that the function starts has the role, so the assertion is correct. One comment on `runOne()` tells this.

`phase()` gets a builder for each step: it calls `inputFor(s, common, extras)` that has one `switch` on `s.role` and calls the builder of the role. `StepExtras` stays as the argument type of `phase()`.

`step-roles.ts` has no value import from `deps.ts`, because `deps.ts` imports `@temporalio/common` and the store types, and the workflow sandbox must not load activity code.

## Tests

- New `apps/factory/test/step-roles.test.ts`:
  - For each role (spec, plan, code, triage, review, qa): `JSON.stringify` of the builder output is equal to a fixed JSON string from the input table. Cases: `prRound` 0 and 2, plan with an empty and a non-empty instruction, code with and without `prReview`, `check`, `instruction`, and `findings`. (R3, R8)
  - The readers with an empty result (only the common fields) give 0, 0, `null`, 1, `false`, `'code'`, and with full fields give the same values back. (R3)
- In `test/activities.test.ts` (or the activity test helper): for a spec, a plan, a code, a triage, and a review run of the simulated agent, the JSON keys of the `runAgentStep()` result are the keys of the result table, and a failed run has only the common keys. (R7, R8)
- `test/workflow.test.ts` and `test/epic-workflow.test.ts`: the recorded inputs (`calls`) keep the same expected values. (R4, R9)
- A type test with `// @ts-expect-error` on `r.specVersion` for `r: StepResult` and on `input.check` for `input: StepInput`. (R1, R2)
- The type check and the lint. (R11)

## Out of scope

- The input of the agents (`AgentInput` in `agent/types.ts`) and the files in the container. The agents do not read `StepInput` or `StepResult`.
- The domain module and `resolvePipeline()` (merged stories of this epic).
- A new stored field such as `role`, and a `patched()` change.
- The database, the dashboard, and the pipeline settings.
