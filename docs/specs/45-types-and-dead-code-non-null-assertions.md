## Summary

**Problem**
- The linter (Biome) gives 82 warnings on the source code. Most are "trust me, this value is there" marks; some code is dead, and error texts are made in different ways.

**Idea**
- Each place that only trusts a value gets a real check: absent values are handled, impossible ones fail with a clear message. The type checker then proves the rest.
- After the cleanup, the linter rule for these marks becomes an error for the source code, so they cannot come back. This changes the decision "Linter and formatter" (the rule was a warning).

**What the agent will do**
1. Add a "run one step" helper in the task workflow (`apps/factory/src/temporal/workflows.ts`) that returns one result, so the spec and code stages need no marks.
2. Replace the marks in `apps/factory/src/`, `packages/shared/src/`, and the dashboard pages with checks or safe reads.
3. Use the shared error-text helper in the configuration, pipeline, prompt, and secret code.
4. Remove the dead code (unused imports, parameters, a board constant, two unused agent result fields) and move the report date formatters to the dashboard formatter file.
5. Reorder the log color rules in `LogView.vue` and one table rule in `style.css` so the linter accepts them, with the same look.
6. Make the rule an error for the source code in `biome.json` and record it in `docs/DECISIONS.md`.

**Result**
- Linter on the source code: 82 warnings → none; a new mark: an unseen warning → a lint error. The factory and the dashboard behave the same.

**No change**
- The pipeline settings, the database, the HTTP API, the prompts, the task states, the CI, and the tests (they keep their marks).

**Risks and assumptions**
- A new check can throw where old code read "undefined"; checks go only where the value is always there now.
- Old workflows replay in Temporal (the workflow engine), so the workflow must call the same activities in the same order.

## Goal

`biome lint apps/*/src packages/*/src` gives no warnings and no infos. The behavior of the factory and the dashboard does not change.

## Current behavior

Biome 2.6.8 on `apps/*/src packages/*/src` reports 82 warnings and 4 infos (counted on commit `77e1064`):

| Rule | Count | Files |
|---|---|---|
| `style/noNonNullAssertion` | 58 | `temporal/workflows.ts` (10), `db/store.ts` (9), `reports/flow.ts` (5), `git/mirror.ts` (4), `config.ts` (3), `prompts/service.ts` (3), `secrets.ts` (3), `temporal/pull-request.ts` (3), `github/pr.ts` (2), `agent/prices.ts` (1); `packages/shared/src/blocks.ts` (3), `period.ts` (1); dashboard `BoardView.vue` (5), `PrLinks.vue` (4), `SpecReview.vue` (1), `ReportsView.vue` (1) |
| `style/noDescendingSpecificity` | 12 | `LogView.vue` (11), `style.css` (1) |
| `correctness/noUnusedFunctionParameters` | 8 | `http/server.ts` (`req`, `reply` in `withTask` handlers) |
| `correctness/noUnusedImports` | 2 | `http/server.ts:18` (`splitBlocks`), `agent/container-agent.ts:19` |
| `style/useImportType` | 1 | `http/server.ts:2` |
| `style/useExportType` | 1 | `temporal/activities.ts:9` |
| `style/useTemplate` (info) | 3 | `events/log.ts:58`, `runner/tar.ts:13, 40` |
| `style/useVueNextTickPromise` (info) | 1 | `LogView.vue:33` |

Paths without a prefix are in `apps/factory/src/`. The issue gives line numbers of an older commit. The lines moved.

Other items of the issue:

- `(err as Error).message` occurs 6 times: `config.ts:230`, `pipeline/load.ts:97`, `prompts/service.ts:114, 147, 182`, `secrets.ts:59`. `errorMessage(err)` exists in `util.ts`.
- `describe()` in `workflows.ts` casts to `Error & { cause?: unknown }`. `target` is `ES2023`, so `Error` has `cause`.
- `pipeline/load.ts`: `f.steps?.[s.role as StepRole]`. `s.role` is already a `StepRole`.
- `config.ts`: the "needs a runner of the type docker" error makes its own prefix and does not use `bad()`.
- `BoardView.vue` imports `TASK_STATE_INFO` and does not use it. The Vue override turns off `noUnusedImports`, so Biome does not report it.
- `BoardView.vue` calls `reviewLink(t)` 3 times for each row, two times with `!`.
- `ClaudeResult.numTurns` and `ClaudeResult.sessionId` (`agent/claude-stream.ts`) are set and never read.
- `ReportsView.vue`: the local `time` formats a duration (or `—`) and hides the name `format.time` (clock time). The local `date` and `dateTime` are general formatters.
- Already done: the `closed` getter of the stream in `http/server.ts` is used (`stream.closed`). The comment in `packages/shared/src/api.ts` says `toPrMs` correctly.

`tsconfig.base.json` has `noUncheckedIndexedAccess: true`. This is why index reads (`rows[0]`, `m[1]`) have the type `T | undefined`.

## Required behavior

- No `!` non-null assertion in `apps/*/src` and `packages/*/src` (`.ts` and `.vue`, template included).
- A value that can be absent is handled. A value that cannot be absent gets a check that throws an `Error` with a message that names the missing item.
- All error texts from an unknown `err` use `errorMessage(err)` (factory) or `errorText(e)` (dashboard).
- The dead code is removed. The CSS rules are reordered with no change to the computed styles.
- `biome.json` makes `style/noNonNullAssertion` an error for the source code and turns it off for the tests.

## Requirements

- R1. `pnpm exec biome lint apps/*/src packages/*/src` exits with code 0 and reports 0 warnings and 0 infos.
- R2. `grep -rnE '[A-Za-z0-9_)\]]!(\.|\[|;|,|\)| )' apps/*/src packages/*/src` finds no non-null assertion (`!=` and `!==` are not assertions). A review confirms this for `.vue` templates.
- R3. `workflows.ts` has a function `runOne(step, extras)` that returns `Promise<StepResult>`. The spec stage and the code stage call it in place of `phase([step], …)` with `[r]` destructuring. `phase()` stays for the parallel checks.
- R4. The workflow calls the same activities, with the same inputs, in the same order as before. The existing workflow tests pass with no change of their expected values.
- R5. `describe()` in `workflows.ts` reads `err.cause` with no cast. Its output does not change.
- R6. `grep -rn 'as Error)' apps/*/src packages/*/src` finds nothing. Each of the 6 places uses `errorMessage(err)`. In `secrets.ts`, the `code` of a `NodeJS.ErrnoException` still comes first when it is present.
- R7. The "needs a runner of the type docker" error in `config.ts` is made with `bad()`. The text of the error does not change.
- R8. `pipeline/load.ts` has no `as StepRole` cast.
- R9. `splitBlocks` is not imported in `http/server.ts`. No `withTask` handler declares a parameter that it does not use. The import in `agent/container-agent.ts` has no unused name.
- R10. `BoardView.vue` does not import `TASK_STATE_INFO`. Each board row computes its review link one time.
- R11. `ClaudeResult` has no `numTurns` and no `sessionId` field, and `claude-stream.ts` does not parse `num_turns` and `session_id`.
- R12. `format.ts` exports `date(iso)` and `dateTime(iso)` with the same output as the old local functions. `ReportsView.vue` imports them. The local duration formatter of `ReportsView.vue` has a name that is not `time` (for example `durationOrDash`).
- R13. In `LogView.vue` and `style.css`, the rules are in an order that Biome accepts. For each element of the log and the tables, the computed style is the same as before.
- R14. `LogView.vue` uses `nextTick()` with no callback (`void nextTick().then(…)` or `await nextTick()`).
- R15. `biome.json`: `style/noNonNullAssertion` is `error` for `apps/*/src/**` and `packages/*/src/**` and `off` for `**/test/**`. `pnpm lint` exits with 0.
- R16. `pnpm typecheck` and `pnpm test` pass.
- R17. `docs/DECISIONS.md` section "Linter and formatter" tells that the rule is now an error for the source code and off for the tests, with the reason. It also lists the dead code that this task removed.

## Design

### Workflow (`temporal/workflows.ts`)

```ts
async function runOne(step: PipelineStep, extras: StepExtras = {}): Promise<StepResult> {
  const [r] = await phase([step], extras);
  if (!r) throw new Error(`The step ${step.name} returned no result.`);
  return r;
}
```

- `phase()` returns only when all steps are fulfilled, so `results.length === steps.length`. The check in `runOne` never fires now. It is not an activity, so replay does not change.
- In `phase()`: read `const first = steps[0]` one time at the start and throw if it is absent. Use `first.state` and `first.role`. Use `const error = settled.find(isRejected)` in place of `errors[0]!`.
- `decision!` after `waitFor`: TypeScript narrows the `let` to `null` and does not see the change from the signal handler. Read it through a function (for example `const takeDecision = () => decision`) and check for `null` with an error. Do not use a cast.
- Spec stage: `const r = await runOne(pipeline.spec, { specMode: mode })`. Code stage: `const code = await runOne(pipeline.code, { … })`.

### Other `!` in the factory and the shared package

Use one of these patterns for each place. Select the pattern from the meaning of the value:

- Database rows after `INSERT … RETURNING` or an aggregate (`db/store.ts`): a local helper `firstRow(rows, what)` that throws `Error("<what>: the query returned no row")`.
- Regex groups and `split` parts (`prompts/service.ts`, `secrets.ts`, `git/mirror.ts`, `config.ts`, `period.ts`): use `?? ''` when an empty value is correct, or destructure and check.
- Child process streams (`git/mirror.ts`): give `spawn` the `stdio: ['pipe', 'pipe', 'pipe']` option, so the Node types give non-null streams. Keep the current `stdio` values if they are different, and check the stream.
- Record lookups (`agent/prices.ts`, `temporal/pull-request.ts`): read into a `const`, check, then use.
- Sorted arrays with a known length (`reports/flow.ts`): return early for an empty array, then read with a check, or use `.at(-1) ?? 0` where `0` is not possible.
- Optional fields that a filter already checked (`reports/flow.ts` `prClosedAt`, `pull-request.ts` `evidence`): use a type guard in the filter, or `?? ''`.
- Arrays with a checked length (`github/pr.ts` `created[0]`, `config.ts` `dup()`): store the item in a `const` and check it.
- `packages/shared/src/blocks.ts`: loop with `for … of` or check the token.

### Dashboard

- `BoardView.vue`: compute the review link of each row one time, for example a `computed` `Map` from task id to link, or a small row component that gets the link as a prop. The template uses the local value under `v-if`.
- `BoardView.vue` `lanes[0]!`, `PrLinks.vue` `links[0]!`, `ReportsView.vue` `waitingNow[0]!`: use a `computed` with the first item, or `?.` with a fallback that the `v-if` already excludes.
- `SpecReview.vue`: `approve` checks `current.value` and returns if it is absent.
- The first `!` of `PrLinks.vue` (`trigger.value!`): check the ref and return.
- `LogView.vue` CSS: put all `.x .text` rules with specificity (0,2,0) first, in their current order, and all rules with (0,3,0) (`.message.assistant`, `.message.system`, `.tool-result.failed-result`, `.finding.blocking`) after them, in their current order. A higher specificity wins with any order, and the order among equal rules does not change, so the computed style is the same.
- `style.css`: move `tr:last-child td` after `.table-box th, .table-box td` (or the other rule before it), with the same reason.

### Configuration

```json
"overrides": [
  { "includes": ["apps/*/src/**", "packages/*/src/**"], "linter": { "rules": { "style": { "noNonNullAssertion": "error" } } } },
  { "includes": ["**/test/**"], "linter": { "rules": { "style": { "noNonNullAssertion": "off" } } } }
]
```

Add these to the existing `overrides` list and keep the Vue override.

## Tests

- Run `pnpm exec biome lint apps/*/src packages/*/src` (R1), `pnpm lint` (R15), `pnpm typecheck`, and `pnpm test` (R16).
- Workflow tests: the existing tests of the spec and code stages pass with no change (R3, R4).
- Add a unit test for `describe()` only if it is exported now. Else the existing failure tests cover it (R5).
- `apps/dashboard/test/format.test.ts`: add tests for `date` and `dateTime` with a fixed ISO value and a fixed locale or a check of the parts (R12).
- `apps/factory/test`: add a test that a `secrets.ts` read error with an `ErrnoException` still shows the `code` (R6), if no test covers it.
- Extend the dashboard source test (it already fails on `(e as Error).message`) to fail when a `.vue` file in `src` contains `)!.` or `]!.` (R2).
- Manual check of R13: open the log of a run in the dashboard and compare the colors with the colors before the change.

## Out of scope

- The `!` in the tests.
- The Vue rules that `biome.json` turns off (`noUnusedVariables`, `noUnusedImports`, `useConst`, `useImportType`, `useButtonType`, `useSemanticElements`).
- A lint step in `.ai-factory/check.sh` or in CI. Only a person changes these folders.
- Refactors beyond the listed items.
