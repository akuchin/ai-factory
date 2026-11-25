## Summary

**Problem**
- Three places in the code build an error text with their own copy of one expression. Two shared helpers already do this work. The copies can drift from the helpers.

**Idea**
- The factory backend and the dashboard each have one helper that turns an unknown error into a text. We replace the three copies with calls to these helpers. The helpers use the same expression, so the error texts stay the same.

**What the agent will do**
1. Change the translator error path in `apps/factory/src/translation/cli/base.ts` to use the backend helper, so the backend has one source of the error text.
2. Change the two error paths in `apps/dashboard/src/components/SpecReview.vue` (the spec review page) to use the dashboard helper, so the dashboard has one source of the error text.

**Result**
- Before: three copies of the error-text expression. After: only the two helpers contain it.
- The operator and the user see no change.

**No change**
- The helpers themselves, the error texts, the secret masking of the translator error, the dashboard layout, and the docs.

**Risks and assumptions**
- The helpers give the same text as the copies, so the behavior does not change.
- No new guard test against new copies: the issue does not ask for it.

## Goal

Remove the duplicate error-text expression. Use the existing helpers `errorMessage()` (factory) and `errorText()` (dashboard). Keep the behavior.

## Current behavior

- `apps/factory/src/util.ts:23` exports `errorMessage(err: unknown): string`, which returns `err instanceof Error ? err.message : String(err)`.
- `apps/dashboard/src/format.ts:55` exports `errorText(e: unknown): string` with the same expression.
- `apps/factory/src/translation/cli/base.ts:122` has `throw new Error(hide(err instanceof Error ? err.message : String(err)));`. The file imports `log` from `../../util`.
- `apps/dashboard/src/components/SpecReview.vue:131` has `translationError.value = e instanceof Error ? e.message : String(e);`.
- `apps/dashboard/src/components/SpecReview.vue:201` has `error: e instanceof Error ? e.message : String(e)`. The file imports `time` from `../format`.

## Required behavior

The three places call the helpers. The text of each error is the same as before.

## Requirements

- R1. `apps/factory/src/translation/cli/base.ts` imports `errorMessage` from `../../util` (in the same import as `log`) and line 122 becomes `throw new Error(hide(errorMessage(err)));`.
- R2. `apps/dashboard/src/components/SpecReview.vue` imports `errorText` from `../format` (in the same import as `time`).
- R3. `SpecReview.vue` line 131 sets `translationError.value = errorText(e)`.
- R4. `SpecReview.vue` line 201 sets `error: errorText(e)`.
- R5. `grep -rnE "instanceof Error \? [a-z]+\.message : String" apps/*/src packages/*/src` finds only `apps/factory/src/util.ts` and `apps/dashboard/src/format.ts`.
- R6. `pnpm typecheck`, `pnpm lint`, and `pnpm test` pass.
- R7. No other file changes. The helpers do not change.

## Design

- A pure substitution of an expression with a call to a function that has the same body. The order of `hide()` and the error text in `base.ts` stays the same: `hide()` gets the text from `errorMessage()`.
- No comments are added (CLAUDE.md rule). No new decision; `docs/DECISIONS.md` already lists `errorText` in `format.ts` as the dashboard helper.

## Tests

- The existing tests of the translator and of the dashboard must pass with no change. They cover the behavior, and the behavior does not change.
- Run the grep of R5 as the check of the removal.
- Run `pnpm typecheck`, `pnpm lint`, and `pnpm test` at the root.

## Out of scope

- Other forms of error-text code (for example, with a different variable name pattern or `JSON.stringify`).
- A lint rule or a test that forbids new copies.
- A merge of the two helpers into `packages/shared`.
