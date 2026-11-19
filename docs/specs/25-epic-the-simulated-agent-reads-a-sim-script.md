## Summary

The simulated agent, the simulated check, and the simulated PR review read separate `sim:<name>` markers from the issue text with regular expressions. Each new test case needs a new marker and new code. The rules of a marker are hidden in the code, and a person cannot set a sequence of results.

The solution: one parser `apps/factory/src/agent/sim-script.ts` reads a fenced `sim` block (and the old markers as short forms) into a typed script. All simulated parts read this script. A catalog `apps/factory/sim-scenarios.yaml` and the command `pnpm sim:seed` create test issues from the catalog.

Order of the stories:
1. `sim-script`: the parser, the change of all simulated parts to the script, the parser tests, and the documents of the format.
2. `sim-outcome-tests` (after 1): workflow tests for each outcome of each role and for a sequence.
3. `sim-seed` (after 1, parallel to 2): the catalog, the seed command, its test, and the README section.

```mermaid
graph TD
  A[sim-script: parser and consumers] --> B[sim-outcome-tests: outcome and sequence tests]
  A --> C[sim-seed: catalog and seed command]
```

## Story 1: sim-script — the parser of the simulation script and its consumers

Goal: only `sim-script.ts` reads `sim:` from the issue text. The old markers give the same runs as before.

Changes:
- New `apps/factory/src/agent/sim-script.ts`: `parseSimScript(issueBody)` returns a typed script or an error with the line of the block. Keys: `plan`, `spec`, `code`, `review`, `qa`, `check`, `pr`. A value is one outcome or a list (`[a, b]`); `#` starts a comment. A selector function gives the outcome for a round or an attempt; the last item applies again.
- The markers are short forms (the block wins for the same key): `sim:fail` = `code: [fail, ok]`, `sim:specfail` = `spec: [fail, ok]`, `sim:blocked` = `code: blocked`, `sim:review` = `review: [changes, approve]`, `sim:loop` = `review: [changes]`, `sim:qa` = `qa: [changes, ok]`, `sim:questions` = `spec: [questions, ok]`, `sim:mermaid` = `spec: [mermaid, ok]`, `sim:check` = `check: [fail, ok]`, `sim:epic` = `plan: epic`, `sim:bigplan` = `plan: bigplan`, `sim:prreview|prspec|prreply` = `pr: <kind>`.
- `SimulatedAgent` (`simulated.ts`), `simulatedCheck()` (`simulated-responder.ts`), `simulatedReviewIds()` and `simulatedPrRound()` (`simulated-pr.ts`) use the script. No regular expression on the issue text stays in these files.
- An invalid script: the simulated agent fails the step with the parser error text.
- `simulatedPlan()` copies the script of the epic into each story body as a `sim` block, without the key `plan`.
- `README.md`: replace the marker table with the block format, the outcomes, and the table of all short forms. `docs/DECISIONS.md`: record the format, the rule "the last item applies again", and the short forms.

Acceptance criteria:
- The current tests (simulated agent, workflow, epic workflow, events, poller, triage, PR review) pass with no change of their expected results.
- Parser tests: each key and outcome, lists, comments, the short forms, the block wins over a marker, an unknown key and an unknown outcome give an error with the line.
- `grep "sim:"` in `apps/factory/src` finds the pattern only in `sim-script.ts` (and in text of messages if needed).
- Type check, lint, and tests pass.

## Story 2: sim-outcome-tests — tests for the outcomes and the sequences

Goal: tests show that each outcome of each role works from a `sim` block.

Changes:
- Tests with a `sim` block for: `spec` ok/questions/mermaid/fail; `code` ok/fail/blocked; `review` and `qa` approve/changes; `check` ok/fail; `plan` task/epic/bigplan; `pr` none/prreview/prspec/prreply.
- A workflow test: `review: [changes, changes, approve]` gives two fix rounds and then a PR.
- Fix small faults in the selection by round or attempt that the tests find.

Acceptance criteria:
- A test for each outcome of each role, with a `sim` block.
- The sequence test passes.
- Type check, lint, and tests pass.

## Story 3: sim-seed — the scenario catalog and the seed command

Goal: a person creates the test issues for the main cases with one command.

Changes:
- New `apps/factory/sim-scenarios.yaml`: scenarios `simple`, `epic`, `spec-questions`, `review-rework`, `review-loop`, `epic-rework`, `pr-review-code`, `pr-review-spec`, `pr-review-reply`, `flaky`, each with name, title, description, and `sim` script.
- New script `apps/factory/scripts/sim-seed.ts` and `pnpm sim:seed --repo <owner/repo> [--label <label>] [--dry-run] [scenario...]` in the root and factory `package.json`. Title `sim: <title>`, body = description + `sim` block. Default label `factory-dev`. It uses the `gh` CLI (`gh issue create`) with the account of the person, not the factory token. `--dry-run` prints the issues.
- `README.md`: a section on `sim:seed`. `docs/DECISIONS.md`: record the seed command and why it uses `gh`.

Acceptance criteria:
- `pnpm sim:seed --dry-run --repo o/r` prints one issue for each scenario.
- A test checks that each scenario of the catalog parses with `parseSimScript()` and that the names are unique.
- An unknown scenario name gives an error.
- Type check, lint, and tests pass.
