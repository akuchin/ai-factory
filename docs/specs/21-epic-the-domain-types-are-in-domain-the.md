## Summary

Three parts of `apps/factory/src` make changes difficult: the domain types are in `db/store.ts`, many places add
`?? LEGACY_PIPELINE.<key>` for old pipelines, and `StepResult`/`StepInput` are one type with optional fields for all
step roles. The behavior and the JSON in the Temporal history must not change.

The work is three refactor stories:

1. `domain-module`: a new `apps/factory/src/domain/` with the domain types and the branch names. All imports change.
2. `resolve-pipeline`: `ResolvedPipeline` and `resolvePipeline()` in `@ai-factory/shared`. The workflow uses only the
   resolved pipeline, and no `?? LEGACY_PIPELINE` stays outside `pipeline.ts` and `db/store.ts`.
3. `step-result-types`: a union of step result types and step input types for each role, typed `runSpec`, `runCode`,
   `runTriage`, and one input function for each role in `phase()`.

Stories 1 and 2 can run at the same time. Story 3 starts after story 2, because both change `temporal/workflows.ts`
and story 3 uses the step type with `model` from story 2.

```mermaid
graph TD
  domain-module["1. domain-module"]
  resolve-pipeline["2. resolve-pipeline"]
  step-result-types["3. step-result-types"]
  resolve-pipeline --> step-result-types
```

## Story 1: domain-module

**The domain types and the branch names are in apps/factory/src/domain/**

Depends on: none

Move the domain types out of the database layer into a new module `apps/factory/src/domain/`. See item 1 of the epic issue.

Changes:
- Add `apps/factory/src/domain/` (for example `task.ts`, `pr.ts`, `issue.ts`, `branches.ts`).
- Move `Task`, `IssueRef`, `PrReviewInput`, `PrTestCase`, `TriageResult`, `NewPrRound`, `FollowedPr` from `db/store.ts` to `domain/`.
- Move `IssueSnapshot` from `agent/types.ts` to `domain/`.
- Move `branchFor`, `branchOf`, `epicBranchFor` from `temporal/deps.ts` to `domain/branches.ts`. Keep the existing comment on `branchOf`.
- `domain/` imports only `@ai-factory/shared` and other files of `domain/`.
- `db/store.ts` imports these types from `domain/`. Do not export them again from `db/store.ts`, `agent/types.ts`, or `temporal/deps.ts` (remove `export type { Task } from '../db/store'` in `deps.ts`). Change the imports of all users: `agent/`, `github/`, `temporal/`, `http/`, `reports/`, `poller.ts`, `main.ts`, `repo-checker.ts`, `runner/`, and the tests in `apps/factory/test/`.
- The types that only the store uses (`FactTask`, `StateLogRow`, `NewRun`, `StoredComment`, the row types) stay in `db/`.
- Only the modules that use the class `Store`, `STOPPED_RUN_ERROR`, or `CHANGES_CHANNEL` import `db/store`.
- `docs/ARCHITECTURE.md` tells about `domain/` and its import rule. `docs/DECISIONS.md` records the decision.

This is a move of code only. Do not change a type or a function body. Do not touch `StepResult`, `StepInput`, or `LEGACY_PIPELINE` (other stories change them).

**Acceptance criteria**

- No file outside apps/factory/src/db/ imports db/store for Task, IssueRef, PrReviewInput, PrTestCase, TriageResult, NewPrRound, or FollowedPr.
- Only the modules that use the class Store, STOPPED_RUN_ERROR, or CHANGES_CHANNEL import db/store.
- domain/ imports nothing from db/, agent/, github/, runner/, temporal/, or http/.
- IssueSnapshot is in domain/; branchFor, branchOf, epicBranchFor are in domain/branches.ts; db/store.ts, agent/types.ts, and temporal/deps.ts do not export them again.
- docs/ARCHITECTURE.md tells about domain/ and docs/DECISIONS.md records the decision.
- The type check, the lint, and the tests pass. The behavior does not change.

## Story 2: resolve-pipeline

**The workflow gets a full pipeline from resolvePipeline()**

Depends on: none

Normalize the pipeline of a task in one pure function. See item 2 of the epic issue.

Changes:
- In `packages/shared/src/pipeline.ts`, add the type `ResolvedPipeline`: the same as `Pipeline`, but `triage`, `plan`, `epic`, `questionTimeoutMinutes`, `maxPrRounds`, `prClosedDays`, and `model` of each step (also the steps in `checks`, `triage`, `plan`) are not optional. Add a type for a step with a required `model` (for example `ResolvedStep`).
- Add the pure function `resolvePipeline(p: Pipeline): ResolvedPipeline`. It sets each missing value from `LEGACY_PIPELINE` with the same rules as now: `triage` from `LEGACY_PIPELINE.triage(p.code.agent)`, `plan` from `LEGACY_PIPELINE.plan(p.spec.agent)`, `epic` from `LEGACY_PIPELINE.epic` (also the missing fields `storySpecApproval`, `maxConflictRounds`, `storyPr` if `epic` can be partial now), and each missing step `model` from `LEGACY_PIPELINE.model`. Do not change the values in `LEGACY_PIPELINE`.
- In `apps/factory/src/temporal/workflows.ts`, call `resolvePipeline()` on the result of the activity `loadPipeline` and use only `ResolvedPipeline` after that. Remove each `?? LEGACY_PIPELINE.<key>` (now at the lines 340, 367, 410, 429, 482, 484, 487, 597, 747, 748). Do not call `resolvePipeline()` in the activity `loadPipeline`: the Temporal history of an old task keeps the old activity result. The function is deterministic, so a replay gives the same result and no `patched()` is necessary.
- `StepInput.step` (in `temporal/deps.ts`) gets the step type with `model`. Remove `?? LEGACY_PIPELINE.model` from `temporal/agent-step.ts:194`, `agent/container-agent.ts:435`, and `agent/simulated.ts:196`. A step input in an old Temporal history can have no `model`: the workflow now always sends a resolved step, but an activity retry of an old scheduled activity reads the old input. Examine this case. If it is possible, keep one fallback in one place (for example in `agent-step.ts`) and tell why in a comment, or resolve the step at the start of the activity with a function from `pipeline.ts`.
- `LEGACY_PIPELINE` is used only in `packages/shared/src/pipeline.ts` and in the SQL default in `db/store.ts` (`LEGACY_PIPELINE.prClosedDays`), except for the case above if it is necessary.
- Tests: `resolvePipeline()` with a pipeline from before each setting gives the values of `LEGACY_PIPELINE`, and a full pipeline does not change. A workflow test (see `apps/factory/test/workflow.test.ts`) runs a task with a saved pipeline that has no `triage`, `plan`, `epic`, `maxPrRounds`, `prClosedDays`, `questionTimeoutMinutes`, and no step `model`, and the behavior is the same as now.
- Update the comments in `pipeline.ts` that tell that the workflow uses `LEGACY_PIPELINE.triage()` or `.plan()`.
- `docs/ARCHITECTURE.md` tells about `resolvePipeline()`. `docs/DECISIONS.md` records the decision. This story does not change the pipeline settings (`schema.ts`, `factory.defaults.yaml`) and does not change the limits in `workflows.ts`, so `docs/PIPELINE.md` needs no change unless it names the `??` fallback.

**Acceptance criteria**

- packages/shared/src/pipeline.ts exports ResolvedPipeline and the pure function resolvePipeline().
- temporal/workflows.ts calls resolvePipeline() on the result of loadPipeline and has no ?? LEGACY_PIPELINE; the activity loadPipeline does not call it.
- LEGACY_PIPELINE is used only in packages/shared/src/pipeline.ts and in the SQL default in db/store.ts (plus at most one documented fallback for old activity inputs).
- The values in LEGACY_PIPELINE do not change. No patched() is added.
- New tests: resolvePipeline() with a pipeline from before each setting gives the LEGACY_PIPELINE values, a full pipeline does not change, and a workflow test with a saved pipeline with no triage, plan, epic, maxPrRounds, prClosedDays, questionTimeoutMinutes behaves the same as now.
- docs/ARCHITECTURE.md tells about resolvePipeline() and docs/DECISIONS.md records the decision.
- The type check, the lint, and the tests pass.

## Story 3: step-result-types

**Each step role has its own step result type and step input type**

Depends on: resolve-pipeline

Give each step role its own result type and input type. See item 3 of the epic issue. This story starts after `resolve-pipeline`: the workflow already uses `ResolvedPipeline`, and `StepInput.step` has a required `model`.

Changes:
- In `temporal/deps.ts`, change `StepResult` to a union of one common part (`step`, `outcome`, `summary`, `findings`, `error`) and one part for each group of roles: spec and plan (`specVersion`, `mermaidErrors`, `openQuestions`, and `planStories` for plan), code (`checkFailed`), triage (`prRoute`), review and qa (the common part only). Keep the comments on the fields that tell the meaning of `null` and of one story.
- Change `StepInput` in the same way: `specMode` only in the input of spec and plan, `instruction` in code and plan, `check` and `prReview` in code, `findings` as now. 
- Change `temporal/step-result.ts`, `temporal/agent-step.ts`, `temporal/agent-input.ts`, the agents, and `temporal/activities.ts` to make and read the new types.
- In `temporal/workflows.ts`, add typed functions on top of `runOne()`, for example `runSpec(step, extras): Promise<SpecStepResult>`, `runPlan(...)`, `runCode(...)`, `runTriage(...)`. The workflow reads `r.specVersion`, `r.mermaidErrors`, `r.openQuestions`, `r.prRoute`, `r.planStories` with no `?? 0`, `?? 1`, or `?? 'code'`. The workflow knows the role from the step that it starts.
- `phase()` makes the input with one function for each role (for example `specInput()`, `codeInput()`), not with conditional spreads.
- Do not change the JSON format of `StepInput` and `StepResult`. The Temporal history of the running tasks keeps these values, and a replay or a retry after a deploy reads them. Do not add a new required field (for example `role`) to the stored values. A field that is optional now and missing in the JSON must stay missing (for example `prRound` when it is 0, `instruction` of plan when it is empty). An old stored result can miss a role field: if the agent step can return a result with no `specVersion` (for example a failed run), the typed function must give the same value as the `??` gives now, in one place, with a comment that tells why.
- Tests: a test for each role compares the JSON of `StepInput` and of `StepResult` with the JSON from before the change (for example with a snapshot or with fixed objects). The existing workflow tests pass with no change of the expected values.
- `docs/ARCHITECTURE.md` tells about the step types for each role. `docs/DECISIONS.md` records the decision.

**Acceptance criteria**

- StepResult and StepInput are unions with one part for each group of roles; the fields of one role are not in the type of another role.
- temporal/workflows.ts has no ?? 0, ?? 1, or ?? 'code' on the fields of a step result, and uses typed functions such as runSpec, runCode, runTriage.
- phase() has no conditional spread by role; one function for each role makes the input.
- Tests show that the JSON of StepInput and StepResult for each role is the same as before the change. No new required field is in the stored values.
- docs/ARCHITECTURE.md tells about the step types and docs/DECISIONS.md records the decision.
- The type check, the lint, and the tests pass. The behavior does not change.
