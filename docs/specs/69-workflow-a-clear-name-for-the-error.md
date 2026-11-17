## Summary

**Problem**
- The workflow file has a local error helper with the name `describe`. Vitest (the test tool) uses the same name for a test group, so a reader can think that the helper is test code.
- The helper has no test.

**Idea**
- Give the helper a clear name and put it in its own small file without imports. The workflow imports it from there.
- Temporal (the workflow engine) records each exported function of the workflow file as a workflow type. A separate file lets the test import the helper and adds no false workflow type.

**What the agent will do**
1. Move the helper from `apps/factory/src/temporal/workflows.ts` to a new file `apps/factory/src/temporal/error-text.ts` with the name `errorText`, and do not change its body.
2. Change the two calls in `workflows.ts` to use the imported `errorText`.
3. Add a unit test `apps/factory/test/error-text.test.ts` for the three kinds of input.

**Result**
- Before: a test-like name in the workflow and no test for the error text → after: a clear name, a tested helper, and the same error text in the task state.

**No change**
- The text of the errors that the dashboard and the issue show.
- The helper `errorMessage` in `src/util.ts`, the workflow logic, the pipeline settings, and `docs/PIPELINE.md`.

**Risks and assumptions**
- Assumption: a separate file is better than an export from the workflow file, because of the Temporal rule above.
- Risk: low. The new file has no imports, so it is safe in the Temporal sandbox.

## Goal

Make the purpose of the error helper of the task workflow clear from its name, and lock its behavior with a unit test.

## Current behavior

`apps/factory/src/temporal/workflows.ts` has this local function at the end of the file:

```ts
function describe(err: unknown): string {
  if (err instanceof Error) {
    const cause = err.cause;
    return cause instanceof Error ? `${err.message}: ${cause.message}` : err.message;
  }
  return String(err);
}
```

The workflow calls it in two places:
- `Infrastructure error: ${describe(firstError.reason)}` for a failed infrastructure activity.
- `describe(err)` for the error of a failed step.

The function is not exported and has no test. The name is the same as `describe` of vitest.

## Required behavior

The helper has the name `errorText`. It is in a separate module that the workflow imports. The output is the same as before for each input.

## Requirements

- R1. The file `apps/factory/src/temporal/error-text.ts` exports a function `errorText(err: unknown): string`. The file has no import statements.
- R2. For an `Error` with no `Error` cause, `errorText` returns `err.message`.
- R3. For an `Error` whose `cause` is an `Error`, `errorText` returns `` `${err.message}: ${err.cause.message}` ``.
- R4. For an `Error` whose `cause` is not an `Error` (for example, a string), `errorText` returns only `err.message`.
- R5. For a value that is not an `Error`, `errorText` returns `String(value)`.
- R6. `apps/factory/src/temporal/workflows.ts` contains no function with the name `describe` and does not export `errorText`. It imports `errorText` from `./error-text` and uses it in the two places that used `describe`.
- R7. The error texts that the workflow writes to the task state do not change. The existing tests in `apps/factory/test/workflow.test.ts` pass with no change.
- R8. `pnpm -r typecheck`, `pnpm -r test`, and `pnpm lint` pass.

## Design

- New file `apps/factory/src/temporal/error-text.ts` with the body of the old function, renamed. No imports: the workflow code runs in the Temporal sandbox, and the module must not use Node.js modules.
- Why a separate module and not an export from `workflows.ts`: the Temporal worker loads `workflows.ts` as `workflowsPath` (`src/main.ts`) and registers each exported function as a workflow type. An exported `errorText` would become a false workflow type. Other helpers that tests use (`roundFromThreads` in `pr-review.ts`) are also in separate modules.
- Do not merge with `errorMessage` in `src/util.ts`. That helper ignores the cause, and `util.ts` is not a module for the workflow sandbox.

## Tests

New file `apps/factory/test/error-text.test.ts` (vitest):
- `new Error('a')` → `'a'` (R2).
- `new Error('a', { cause: new Error('b') })` → `'a: b'` (R3).
- `new Error('a', { cause: 'b' })` → `'a'` (R4).
- `'x'` → `'x'`, `42` → `'42'`, and `undefined` → `'undefined'` (R5).

The existing workflow tests cover R7. Run `pnpm -r typecheck`, `pnpm -r test`, and `pnpm lint` (R8).

## Out of scope

- A change of the error text format.
- Changes to `errorMessage` or other error helpers.
- Other renames in the workflow file.
