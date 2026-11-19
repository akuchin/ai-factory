## Summary

**Problem**
- The simulated (test) agent now reads a `sim` block (a short script in the issue text) that sets the result of each step. No test shows that each result of each step works, and no test runs a full task with a sequence of results.

**Idea**
- We add one test file. It runs the simulated agent, the simulated check, and the simulated PR review directly, once for each result that a `sim` block can set, and checks the visible effect.
- A second part of the file runs the real task workflow on the test Temporal server (the workflow engine). Each step goes to the real simulated agent, so the `sim` block of the issue alone sets the path of the task.

**What the agent will do**
1. Add the test file `apps/factory/test/sim-outcomes.test.ts` with one test for each result of each step (spec, code, review, QA, check, plan, PR review), so that each result has proof.
2. Add to the same file a workflow test: "the review requests changes two times, then approves" must give two fix rounds and then a normal PR.
3. Fix small faults in the selection of the result by round or by attempt in `apps/factory/src/agent/simulated.ts` or `apps/factory/src/agent/sim-script.ts`, only if a new test finds one.

**Result**
- Before: the `sim` block results have no proof in tests → after: each result and one full sequence have a test that fails when the result breaks.

**No change**
- The `sim` block format, the old `sim:` markers, the workflow, the pipeline settings, the README, and the scenario catalog and seed command (another story of the epic).

**Risks and assumptions**
- The workflow test sends each step to the simulated agent through a small adapter in the test, not through the full step activity with a database. This keeps the test fast and stable.
- The diagram test uses the real diagram checker of the factory. It needs no network.

## Goal

Tests show that each outcome of each role works from a `sim` block, and that a sequence of outcomes gives the expected path of the task.

## Current behavior

- `apps/factory/src/agent/sim-script.ts` parses the `sim` block and the old markers. `simOutcome(script, key, index)` selects the item; the last item applies again.
- `SimulatedAgent` (`apps/factory/src/agent/simulated.ts`) selects:
  - `spec`, `code`, `plan` by `attemptIndex(input)` = max(`attempt` − 1, count of `failed` in `previousOutcomes`). In the factory, `attempt` is the count of all earlier runs of the step + 1 (`src/temporal/agent-step.ts`).
  - `review`, `qa` by `input.round`.
- `simulatedCheck(issueBody, round)` (`src/runner/simulated-responder.ts`) selects `check` by round.
- `simulatedReviewIds()` and `simulatedPrRound()` (`src/github/simulated-pr.ts`) use `pr` item 0.
- `test/sim-script.test.ts` tests the parser, the parser error in a step, `code: [fail, fail, ok]`, the story script, and a bad script in the check and the PR review. No test covers each outcome, and no workflow test uses a `sim` block.

## Required behavior

Each outcome of each role gives the effect below. A workflow with only a `sim` block in the issue follows the sequence of the block.

| Role | Outcome | Effect |
|---|---|---|
| spec | ok | succeeded; `out/spec.md` has a correct diagram; `out/questions.json` is `[]` |
| spec | questions | succeeded; `out/questions.json` has 2 questions |
| spec | mermaid | succeeded; the diagram checker reports at least one error in `out/spec.md` |
| spec | fail | failed |
| code | ok | succeeded |
| code | fail | failed |
| code | blocked | blocked with a problem report; succeeded when the spec has `**R5**` or an instruction is given |
| review | approve / ok | no blocking finding |
| review | changes | one blocking finding with source `review` |
| qa | approve / ok | no finding |
| qa | changes | one blocking finding with source `qa` |
| check | ok | exit code 0 |
| check | fail | exit code 1 |
| plan | task | split check: 1 story |
| plan | epic | 3 stories |
| plan | bigplan | 5 stories |
| pr | none | no simulated PR review |
| pr | prreview / prspec / prreply | one simulated review; the simulated triage gives the route `code` / `spec` / `reply` |

## Requirements

- **R1** For each outcome of `spec` (`ok`, `questions`, `mermaid`, `fail`), a test runs `SimulatedAgent` with a `sim` block and checks the effect of the table. The `mermaid` and `ok` tests use `checkMermaid()` from `src/pipeline/mermaid.ts` on `out/spec.md`.
- **R2** For each outcome of `code` (`ok`, `fail`, `blocked`), a test checks the run outcome. The `blocked` test also checks that a spec with `**R5**`, and also an instruction, give `succeeded`.
- **R3** For `review` and `qa`, a test checks `approve`, `ok`, and `changes` by the blocking findings of the result.
- **R4** For `check`, a test checks `ok` and `fail` with `simulatedCheck()`, and `check: [fail, ok]` gives exit code 1 in round 0 and 0 in round 1.
- **R5** For `plan`, a test checks that `task` with the split check gives 1 story, `epic` gives 3 stories, and `bigplan` gives 5 stories.
- **R6** For `pr`, a test checks that `none` gives no review IDs, and that `prreview`, `prspec`, and `prreply` give one review ID before a review is recorded and none after. The simulated triage of `simulatedPrRound()` for each one gives the route `code`, `spec`, and `reply` (computed with `prRoute()` from `@ai-factory/shared`).
- **R7** A list value selects by the index: for `spec` and `code` by the attempt, for `review` and `qa` by the round. One test per role group shows that the second item applies at index 1 and the last item applies past the end.
- **R8** A workflow test runs `taskWorkflow` with an issue that has only `review: [changes, changes, approve]`. The result: code runs in rounds 0, 1, and 2; review runs in rounds 0, 1, and 2; one PR that is not a draft; the task ends `merged` after the test merges the PR.
- **R9** A workflow test with `review: [changes]` gives a draft PR after `maxFixRounds` fix rounds of the test pipeline.
- **R10** All tests of R1–R9 put the outcome in a `sim` block, not in an old marker.
- **R11** If a test of R1–R9 finds a fault in the selection by round or by attempt, the fix is in `simulated.ts` or `sim-script.ts`, and the current tests (`sim-script.test.ts`, `workflow.test.ts`, `epic-workflow.test.ts`, `triage.test.ts`, `simulated-runner.test.ts`) pass with no change of their expected results.
- **R12** `pnpm typecheck`, `pnpm lint`, and `pnpm test` pass.

## Design

### Unit part

- A helper `run(role, body, opts)` builds an `AgentInput` like the helper in `test/sim-script.test.ts` (round, attempt, `previousOutcomes`, `spec`, `instruction`, `splitCheck`, `prReview` are options). It runs `new SimulatedAgent(0)` on a `SimulatedRunner` workspace.
- A helper `block(...lines)` makes the `sim` fence.
- Use `describe.each` / `it.each` over the table rows where the check is the same, so the list of outcomes is visible in one place.
- The questions are in `r.outputs['out/questions.json']` (decode and parse). The spec is in `r.outputs['out/spec.md']`. The stories are in `r.plan.stories`.
- For `pr`, the triage test runs `SimulatedAgent` with the `triage` step of `defaultPipeline('simulated')` and `prReview = simulatedPrRound(body)`. It maps the kinds of the triage result to `prRoute(kinds, null)`, like `test/triage.test.ts`.

### Workflow part

```mermaid
sequenceDiagram
  participant T as Test
  participant W as taskWorkflow
  participant A as Adapter runAgentStep
  participant S as SimulatedAgent
  T->>W: start (taskId 1)
  loop each step
    W->>A: StepInput (step, round)
    A->>S: AgentInput (issue body with sim block, attempt from call count)
    S-->>A: AgentResult (outcome, findings)
    A-->>W: StepResult
  end
  W->>T: state pr_ready
  T->>W: PR merged signal
```

- The test uses `TestWorkflowEnvironment.createTimeSkipping()` and a `Worker` with `src/temporal/workflows.ts`, like `test/workflow.test.ts`.
- The fake activities are the minimum set of `test/workflow.test.ts`: `recordState`, `loadPipeline` (`defaultPipeline('simulated')`, `specApproval: 'auto'`, `epic.autoSplit: false`), `commitSpec`, `acceptRecommended`, `recordDecision`, `openPullRequest` (records `draft`), `startPrRound`, `answerPrRound`, `runAgentStep`.
- `runAgentStep` keeps the earlier outcomes for each step name. It sets `attempt` = count + 1 and `previousOutcomes`, as `agent-step.ts` does. It maps the `AgentResult` to a `StepResult` (`step`, `outcome`, `summary`, `findings`, `usage`, and for the spec step `specVersion` and `mermaidErrors: 0`).
- The test merges the PR at `pr_ready` with `prEventSignal({ kind: 'merged' })`, then reads the workflow result.
- The asserts use `pipeline.maxFixRounds`, not a fixed number.

### Faults

- If a test of R7–R9 fails because of the selection index, change only the index (for example `attemptIndex()`), and keep the old marker behavior (R11). If no test fails, no source file changes.

## Tests

- `apps/factory/test/sim-outcomes.test.ts`: R1–R10.
- The current test files run with no change: R11.
- `pnpm` type check, lint, and test of the factory: R12.

## Out of scope

- The scenario catalog `sim-scenarios.yaml` and `pnpm sim:seed` (story `sim-seed`).
- Changes of the `sim` format, the outcomes, the markers, the README, or `docs/DECISIONS.md`.
- A test through the full step activity with a database and the simulated runner.
