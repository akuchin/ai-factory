## Summary

**Problem**
- The test (simulated) agent, the simulated check, and the simulated PR review each look for their own text markers such as `sim:fail` in the issue text. The rules of each marker are hidden in the code, and a sequence like "request changes two times, then approve" is not possible.

**Idea**
- An issue can have one small `sim` block: a list of lines "step: result" or "step: [result, result, ...]". One parser reads this block and the old markers. The old markers become short forms of the same lines, so old test issues give the same runs.
- Each simulated part asks the parser for the result of its step in the current round or attempt. When the list ends, the last result applies again.

**What the agent will do**
1. Add the parser in `apps/factory/src/agent/sim-script.ts`. It reads the block and the old markers and gives a typed script, or an error with the line.
2. Change the simulated agent in `apps/factory/src/agent/simulated.ts` to take each result from the script, and to fail the step with the parser error for a bad block.
3. Change the simulated check (`runner/simulated-responder.ts`) and the simulated PR review (`github/simulated-pr.ts`) to read the same script.
4. Make the simulated epic plan copy the script of the epic into each story as a `sim` block, with no plan line.
5. Add parser tests, and update `README.md` and `docs/DECISIONS.md` with the block format and the table of all short forms.

**Result**
- Before: a new test case needs a new marker and new code; the README lists only part of the markers. After: a person writes a `sim` block with any sequence of results; the README lists all results and all markers.

**No change**
- The real agents, the workflow, the pipeline settings, and the dashboard. The scenario catalog and the seed command (other story). The tests for each result (other story).

**Risks and assumptions**
- Two old markers for the same step (for example the "bad diagram" and "questions" markers together) join into one list in a fixed order. In rare combinations the order of the results can change. No current test uses such a combination.
- The parser is a small line reader, not a YAML library, so the error can show the line of the block.
- An unknown old marker (for example `sim:foo`) stays ignored, as now. An unknown key or result in a `sim` block is an error.

## Goal

Only `apps/factory/src/agent/sim-script.ts` reads `sim:` and the `sim` block from the issue text. All simulated parts get their results from one typed script. The old markers give the same runs as before.

## Current behavior

- `SimulatedAgent.run()` (`apps/factory/src/agent/simulated.ts:57`) collects markers with `/sim:[a-z]+/g`. Each marker is an `if`:
  - `fail`: the code step fails while `previousOutcomes` has no `failed`.
  - `specfail`: the same for the spec step.
  - `blocked`: the code step returns `blocked` while the spec has no `**R5**` and no instruction exists.
  - `review`: a blocking review finding in round 0. `loop`: in each round.
  - `qa`: a blocking QA finding in round 0.
  - `questions`: two questions while `input.spec === null`. `mermaid`: a bad diagram while `input.spec === null`.
- `simulatedPlan()` uses `/sim:(epic|bigplan)/` and `/sim:bigplan/`, and copies all markers into each story body.
- `simulatedCheck()` (`runner/simulated-responder.ts`) fails round 0 for `sim:check`. It gets the text of `input/issue.md` (title and body).
- `simulatedReviewIds()` and `simulatedPrRound()` (`github/simulated-pr.ts`) use `/sim:(prreview|prspec|prreply)\b/`. `poller.ts` and `temporal/pr-review.ts` call them with `store.lastIssueBody()`.

## Required behavior

### Block format

````md
```sim
plan: epic              # task, epic, or bigplan
spec: [questions, ok]
code: [fail, ok]
review: [changes, changes, approve]
qa: ok
check: [fail, ok]
pr: prreview
```
````

- One fenced block with the language `sim`. Each non-empty line is `key: value`. `#` starts a comment up to the end of the line. Blank lines and comment lines are ignored.
- A value is one outcome or a list `[a, b, ...]` with one or more items. Spaces around items are ignored.
- Keys and outcomes:

| Key | Outcomes | Index of the item | Default |
|---|---|---|---|
| `plan` | `task`, `epic` (3 stories), `bigplan` (5 stories) | attempt − 1 of the plan step | `task` |
| `spec` | `ok`, `questions`, `mermaid`, `fail` | attempt − 1 of the spec step | `ok` |
| `code` | `ok`, `fail`, `blocked` | attempt − 1 of the code step | `ok` |
| `review` | `approve` (alias `ok`), `changes` | round | `approve` |
| `qa` | `approve` (alias `ok`), `changes` | round | `approve` |
| `check` | `ok`, `fail` | round | `ok` |
| `pr` | `none`, `prreview`, `prspec`, `prreply` | 0 (the factory makes one simulated PR review) | `none` |

- "attempt − 1" is the count of the earlier runs of the same step of the task (`AgentInput.attempt - 1`). When the index is past the end of the list, the last item applies.
- `blocked` holds while the spec has no `**R5**` and no instruction exists. When the condition ends, the item acts as `ok`.

### Short forms

| Marker | Script line |
|---|---|
| `sim:fail` | `code: [fail, ok]` |
| `sim:specfail` | `spec: [fail, ok]` |
| `sim:blocked` | `code: blocked` |
| `sim:review` | `review: [changes, approve]` |
| `sim:loop` | `review: [changes]` |
| `sim:qa` | `qa: [changes, ok]` |
| `sim:questions` | `spec: [questions, ok]` |
| `sim:mermaid` | `spec: [mermaid, ok]` |
| `sim:check` | `check: [fail, ok]` |
| `sim:epic` | `plan: epic` |
| `sim:bigplan` | `plan: bigplan` |
| `sim:prreview`, `sim:prspec`, `sim:prreply` | `pr: prreview`, `pr: prspec`, `pr: prreply` |

- A marker is `sim:` followed by lowercase letters, at a word boundary (`\bsim:[a-z]+\b`). "sim: text" (with a space) is not a marker. An unknown marker is ignored.
- Two markers for the same key join in the order of the table above: the list is the items of each marker with no final default item, then the last item of the last marker. Examples: `sim:specfail sim:questions` = `spec: [fail, questions, ok]`. `sim:blocked sim:fail` = `code: [blocked, fail, ok]`. `sim:review sim:loop` = `review: [changes]` (`loop` comes later in the table and replaces `review`).
- A key of the `sim` block replaces the markers for the same key.

## Requirements

- **R1** `parseSimScript(text)` returns `{ ok: true, script }` for a text with no block and no markers. Each key gives its default outcome for each index.
- **R2** The parser reads each key and each outcome of the table "Keys and outcomes", as one value and as a list. `ok` for `review` and `qa` gives `approve`.
- **R3** `#` comments, blank lines, and spaces around list items do not change the result.
- **R4** `simOutcome(script, key, index)` gives the item at `index`, or the last item when `index` is past the end, or the default when the key is not set.
- **R5** An unknown key, an unknown outcome, an empty list, a duplicate key, a line with no `:`, and a second `sim` block each give `{ ok: false, error }`. The error text has the line number in the block (1 is the first line after the fence) and the text of the line. Example: `sim block, line 2: unknown outcome "maybe" for "review" (approve, ok, changes)`.
- **R6** Each marker of the table "Short forms" gives its script line. Two markers for the same key join as the section "Short forms" tells. A block key replaces the markers for that key.
- **R7** With only the old markers, the simulated agent, the check, and the PR review give the same results as before. The current tests (simulated agent, workflow, epic workflow, events, poller, triage, PR review) pass with no change of their expected results.
- **R8** When the parser returns an error, `SimulatedAgent.run()` returns a `failed` result with the parser error text as the error, before it writes outputs.
- **R9** When the parser returns an error, `simulatedCheck()` and `simulatedReviewIds()` / `simulatedPrRound()` use the default outcomes (`ok`, `none`). They do not throw. The agent step shows the error (R8).
- **R10** `simulatedPlan()` writes into each story body one `sim` block that has all keys of the epic script that are set, except `plan`, in the order of the table "Keys and outcomes". The parser reads this block back to the same script without `plan`. A story body has no `sim:` markers.
- **R11** In `apps/factory/src`, `grep -rn "sim:"` finds the pattern only in `agent/sim-script.ts`, and in message texts (for example `Simulated review (sim:prreview)`). No other file in `apps/factory/src` has a regular expression on the issue text for the simulation.
- **R12** `README.md` replaces the marker table with the block format, the table of the outcomes, the index rule, and the table of all short forms. `docs/DECISIONS.md` records the format, the rule "the last item applies again", the index of each key, and the short forms, in the sections "Simulation triggers".
- **R13** The factory type check, the lint, and the tests pass.

## Design

```mermaid
flowchart LR
  issue["issue text"] --> parse["parseSimScript()"]
  parse -->|script| agent["SimulatedAgent.run()"]
  parse -->|script| check["simulatedCheck()"]
  parse -->|script| pr["simulatedReviewIds() / simulatedPrRound()"]
  parse -->|error| fail["agent step: failed with the error"]
  agent --> plan["simulatedPlan(): sim block in each story"]
```

### `apps/factory/src/agent/sim-script.ts` (new)

```ts
export type SimKey = 'plan' | 'spec' | 'code' | 'review' | 'qa' | 'check' | 'pr';
export interface SimOutcomes {
  plan: 'task' | 'epic' | 'bigplan';
  spec: 'ok' | 'questions' | 'mermaid' | 'fail';
  code: 'ok' | 'fail' | 'blocked';
  review: 'approve' | 'changes';
  qa: 'approve' | 'changes';
  check: 'ok' | 'fail';
  pr: 'none' | 'prreview' | 'prspec' | 'prreply';
}
export type SimScript = { [K in SimKey]?: SimOutcomes[K][] };
export type SimParse = { ok: true; script: SimScript } | { ok: false; error: string };

export function parseSimScript(text: string): SimParse;
export function simOutcome<K extends SimKey>(script: SimScript, key: K, index: number): SimOutcomes[K];
export function formatSimScript(script: SimScript): string; // the fenced block, for simulatedPlan()
```

- One constant table gives, for each key, the allowed outcomes, the aliases (`ok` → `approve`), and the default. The parser, `simOutcome()`, and the error texts use this table. A new outcome later is one new value in this table and one branch in the simulated agent.
- The block is found with a fence regular expression (```` ```sim ```` up to the next ```` ``` ````). The text outside the block is searched for markers, so a `sim:` word in the block does not count as a marker.
- A small line parser, not the `yaml` library: the format is small, and the line number of an error is easy to give.

### `apps/factory/src/agent/simulated.ts`

- `run()` parses `input.issue.body` one time. On an error it returns `failedResult(error, { summary: 'The sim script is not valid.', usage })` (R8). The `markers` set goes away; the private methods get the script.
- `code`: `o = simOutcome(script, 'code', input.attempt - 1)`. `blocked` when `o === 'blocked'` and the old R5 or instruction condition holds. `fail` gives the old failure text and the failed `gradlew` output in the action list.
- `spec`: `o = simOutcome(script, 'spec', input.attempt - 1)`. `fail` gives the old failure; `questions` gives the two questions; `mermaid` gives the bad diagram.
- `review` and `qa`: `simOutcome(script, role, input.round) === 'changes'` gives the old blocking finding.
- `plan`: `simOutcome(script, 'plan', input.attempt - 1)`. `task` keeps the old behavior: one story for a split check, else 3 stories. `epic` gives 3 stories, `bigplan` 5 stories.
- The texts of the errors keep the marker names where the tests read them, for example `(sim:blocked)`. This is message text (R11).

Equality with the old rules (R7): the old "no earlier failed run" for `fail` and `specfail` and the old "`input.spec === null`" for `questions` and `mermaid` are the first run of the step in all current tests, so index `attempt − 1` with `[x, ok]` gives the same result.

### `runner/simulated-responder.ts` and `github/simulated-pr.ts`

- `simulatedCheck(issueBody, round)`: `fail` when `simOutcome(script, 'check', round) === 'fail'`.
- `simulatedReviewIds(issueBody, prReviewId)`: one review ID when `simOutcome(script, 'pr', 0) !== 'none'` and `prReviewId === null`.
- `simulatedPrRound(issueBody)`: the kind from `simOutcome(script, 'pr', 0)`; `none` gives the `prreview` round, as now.
- The signatures stay the same, so `poller.ts`, `temporal/pr-review.ts`, and the tests need no change.

## Tests

- New `apps/factory/test/sim-script.test.ts`:
  - R1, R4: an empty text gives the defaults; index past the end gives the last item.
  - R2: each key with each outcome, one value and a list; `ok` alias.
  - R3: comments, blank lines, spaces.
  - R5: each error case, with the line number and the line text in the error.
  - R6: each short form; two markers for the same key; a block key wins over a marker; `sim: text` is not a marker; an unknown marker is ignored.
  - R10: `parseSimScript(formatSimScript(s))` gives `s` for a script with all keys.
- `apps/factory/test/sim-script.test.ts` also runs `SimulatedAgent` with the test runner of `events.test.ts`: add a case for R8 (a block with an unknown outcome fails the step with the error text) and for R10 (a story body of `sim:epic sim:review` has a `sim` block with `review` and no `plan`, and has no `sim:` marker).
- R9: a case for `simulatedCheck()` and `simulatedReviewIds()` with a bad block.
- R7: the current tests pass with no change.
- R11: a test reads the `.ts` files of `apps/factory/src` and checks that no file other than `agent/sim-script.ts` has a regular expression literal that contains `sim:`.

## Out of scope

- Tests for each outcome of each role and for a sequence of rounds in the workflow (story `sim-outcome-tests`).
- `apps/factory/sim-scenarios.yaml` and `pnpm sim:seed` (story `sim-seed`).
- New outcomes or new simulated texts.
- The real agents and the pipeline settings.
