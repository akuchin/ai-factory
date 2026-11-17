## Summary

**Problem**
- Some code uses a conditional expression inside another conditional expression ("a ? b : c ? d : e"). This is difficult to read, and the linter does not report it.

**Idea**
- Biome (the linter of the repository) has a rule that rejects nested conditional expressions. The rule is not in its default set. We turn it on as an error, and we rewrite the 7 places that it finds now with plain `if` statements, a `switch`, or a small lookup table. Then a new nested conditional cannot come back, because the factory check fails on a lint error.

**What the agent will do**
1. Turn on the rule as an error for all files in `biome.json`, so that the lint and the factory check reject a new nested conditional.
2. Rewrite the 2 places in the dashboard (`SpecReview.vue`, `TaskView.vue`) with a small function or a lookup table.
3. Rewrite the 4 places in the agent code (`copilot-stream.ts`, `simulated.ts`, `types.ts`) with `if` statements or a helper function.
4. Rewrite the 1 place in the source rules test (`sources.test.ts`) with `if` statements.
5. Record the rule in the linter section of `docs/DECISIONS.md`.

**Result**
- Before: nested conditionals pass the lint. After: the lint reports them as errors, and the code has none.
- The behavior of the dashboard, the agents, and the tests does not change.

**No change**
- The other lint rules, the formatter settings, `.ai-factory/check.sh` (the factory check), and the tests' expected values.

**Risks and assumptions**
- The rule applies also to tests and to Vue templates, as the issue lists a test file and template lines.
- A rewrite can change behavior by error; the existing tests and the type check find most such errors.

## Goal

Make the code easier to read: no nested conditional (ternary) expressions in `apps/` and `packages/`, and a lint rule that keeps it so.

## Current behavior

- `biome.json` uses the `recommended` preset. `style/noNestedTernary` is not in it.
- `biome lint --only=style/noNestedTernary apps packages` reports 7 places:
  - `apps/dashboard/src/components/SpecReview.vue:231`: `:class="part.added ? 'add' : part.removed ? 'del' : 'same'"`.
  - `apps/dashboard/src/views/TaskView.vue:67`: `action === 'stop' ? api.stop(id) : action === 'retry' ? api.retry(id) : api.cancel(id)`.
  - `apps/factory/src/agent/copilot-stream.ts:104`: `subtype: isError ? (this.error ? 'error' : \`exit code ${exitCode}\`) : 'success'`.
  - `apps/factory/src/agent/simulated.ts:141`: `failRole` from `input.step.role` (`code` → `'fail'`, `spec` → `'specfail'`, other → `null`).
  - `apps/factory/src/agent/simulated.ts:186`: `replies` (spec role → spec replies; code role with `prReview` → PR replies; else `undefined`).
  - `apps/factory/src/agent/types.ts:160`: `requiredRunnerType` (declared value, else `'docker'` for legacy, else `null`).
  - `apps/factory/test/sources.test.ts:11`: `files()` (directory → recurse; `.ts` → `[p]`; else `[]`).

## Required behavior

- `style/noNestedTernary` is an error for all linted files.
- The 7 places use `if`, `switch`, a lookup table, or a helper function. Each gives the same value as before for each input.

## Requirements

- R1: `biome.json` sets `linter.rules.style.noNestedTernary` to `"error"` at the top level. No override turns it off.
- R2: `biome lint --only=style/noNestedTernary apps packages` reports 0 diagnostics.
- R3: `pnpm lint` gives no diagnostics, and `node_modules/.bin/biome ci --error-on-warnings .` passes.
- R4: `pnpm -r typecheck` passes.
- R5: `pnpm -r test` passes. No test expectation changes.
- R6: Each of the 7 places gives the same result as before for each input (the mappings in "Current behavior").
- R7: A new nested ternary in any `.ts` or `.vue` file of `apps/` or `packages/` makes `pnpm lint` fail. Test by hand: add one, run `pnpm lint`, see the error, remove it.
- R8: `docs/DECISIONS.md`, section "Linter and formatter", tells that `style/noNestedTernary` is an error for all files, with the issue number #68.

## Design

- `biome.json`: `"style": { "noNonNullAssertion": "warn", "noNestedTernary": "error" }` in the top-level `linter.rules`.
- `SpecReview.vue`: add a function `partClass(part)` in the script that returns `'add'`, `'del'`, or `'same'` with `if` statements. The template uses `:class="partClass(part)"`.
- `TaskView.vue`: use a lookup table `{ stop: api.stop, retry: api.retry, cancel: api.cancel }` indexed by `action`, or a `switch` in the callback. Keep `cancel` as the default for the other values, as now. If the type of `action` is a union of the three values, a typed `Record` is enough.
- `copilot-stream.ts`: compute `subtype` before the object with `let` and `if`, or with a nested `if` in a small helper. `text` has one level only, so it stays.
- `simulated.ts:141`: compute `failRole` with a `switch` on `input.step.role` or a lookup table `{ code: 'fail', spec: 'specfail' }` with `?? null`. Keep the type `'fail' | 'specfail' | null`.
- `simulated.ts:186`: move the reply logic to a function (for example `simulatedReplies(input)`) with `if` statements and early returns. The inner one-level ternary in the PR replies can stay.
- `types.ts:160`: compute `requiredRunnerType` before the return with an `if` chain: the declared value when it is not `undefined`, else `'docker'` when `legacy`, else `null`. Do not use `??`, because a declared `null` is valid and must stay `null`.
- `sources.test.ts`: in `flatMap`, use `if (statSync(p).isDirectory()) return files(p); return p.endsWith('.ts') ? [p] : [];`.
- Do not write comments that repeat the code (CLAUDE.md).

## Tests

- No new automated test: the lint rule is the check, and the behavior does not change.
- Run `biome lint --only=style/noNestedTernary apps packages` (R2), `pnpm lint` (R3), `pnpm -r typecheck` (R4), `pnpm -r test` (R5).
- The existing tests of the simulated agent, the Copilot stream parser, the agent requirements in `types.ts`, and the source rules cover R6.
- R7: a manual check, see the requirement.

## Out of scope

- Other style rules that are not in the recommended set.
- Refactors of the 7 places beyond the removal of the nested ternary.
- Changes to `.ai-factory/check.sh` and `.github/workflows/`.
