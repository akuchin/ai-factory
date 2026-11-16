## Summary

**Problem**
- The factory web server answers each error with code 500 and the raw error text: a bad request looks like a server fault, and database text goes to the browser. The comment actions skip the task checks, and long text is cut with no warning.

**Idea**
- The common error handler keeps the "bad request" code that the web framework already sets. For a real server fault, it sends one fixed message and writes the details only to the factory log. The routes check each input before they use it: the run ID must have the database ID format, the task must exist and wait for review, and the text must not be longer than the limit. A bad input gets a clear 4xx answer, so no database error occurs.

**What the agent will do**
1. Change the error handler in `apps/factory/src/http/server.ts`, so that 4xx codes stay and 5xx answers contain no error text.
2. Add a check of the run ID format in `apps/factory/src/http/params.ts` and use it in the live log route, so that a bad ID gives 400.
3. Put the comment delete and resolve routes in `server.ts` through the same task check as the other task routes, with the "spec waits for review" state check.
4. Send the board change message in `apps/factory/src/db/store.ts` only when a comment really changed.
5. Add one text limit to the request body rules in `apps/factory/src/http/bodies.ts`, and remove the silent cut in `server.ts` and `http/comments.ts`.
6. Show the comment resolve button in the dashboard (`apps/dashboard/src/components/SpecReview.vue`) only during the review.

**Result**
- Bad JSON or a bad run ID: 500 with internal text → 400 with a clear message.
- A database fault: 500 with the database text → 500 with "Internal server error.", details in the log.
- A comment action on an unknown task: 409 → 404; outside the review: allowed → 409; too long text: cut → 400.

**No change**
- The database schema, the workflow, the agent runs, and the other routes.

**Risks and assumptions**
- After this change, a person cannot resolve an answered comment after the spec approval. We accept this: the issue asks for the same state rule as for a new comment.

## Goal

The HTTP API gives 4xx for each bad request and never sends internal error text in a 5xx answer. The comment routes use the same checks as the other task routes. Too long text is refused, not cut.

## Current behavior

- `app.setErrorHandler` in `apps/factory/src/http/server.ts` sends each error as 500 with `errorMessage(err)`. A Fastify 4xx error (bad JSON, wrong content type) becomes 500. Postgres error text goes to the client. The test "R16" in `apps/factory/test/http.test.ts` expects this text.
- `GET /api/runs/:runId/events` gives `runId` to `store.getRun` with no check. `runs.id` is a `uuid`, so `/api/runs/abc/events` gives 500 with "invalid input syntax for type uuid".
- `DELETE /api/tasks/:id/comments/:commentId` and `POST /api/tasks/:id/comments/:commentId/resolve` do not use `withTask`. An unknown task gives 409, not 404. The routes work in each task state.
- `store.removeOpenComment` and `store.resolveComment` call `notify('tasks')` also when `rowCount` is 0.
- The comment body (`http/comments.ts`) and the problem instruction (`server.ts`, `problem/resolve`) are cut to 10,000 characters with no warning. The schemas in `http/bodies.ts` have no maximum.

## Required behavior

- A 4xx error from Fastify keeps its status code and its message.
- A 5xx error gives a fixed message. The factory log has the details.
- A bad run ID gives 400 before the database query.
- The comment delete and resolve routes give 400 for a bad ID, 404 for an unknown task, and 409 when the task state is not `spec_review`.
- Text longer than 10,000 characters gives 400.

## Requirements

- R1. The error handler sends `err.statusCode` and `{ error: err.message }` when `err.statusCode` is an integer from 400 to 499.
- R2. For each other error, the error handler sends 500 and `{ error: 'Internal server error.' }`. It writes `errorMessage(err)` to the log with `log('http', ...)`. The answer body does not contain the error text.
- R3. `http/params.ts` exports `parseUuid(value: unknown): string | null`. It returns the value for a string in the UUID format (8-4-4-4-12 hex digits, upper or lower case). It returns `null` for each other value.
- R4. `GET /api/runs/:runId/events` gives 400 with `{ error: 'The run ID must be a UUID.' }` when `parseUuid` returns `null`. It does not call `store.getRun` in this case. An unknown valid UUID gives 404 as before.
- R5. The comment delete and resolve routes use `withTask`. A bad task ID gives 400, an unknown task gives 404 `{ error: 'Task not found.' }`.
- R6. The comment delete and resolve routes give 409 with `{ error: 'Comments are possible only during the spec review.' }` when the task state is not `spec_review`. They do not call the store in this case.
- R7. A bad comment ID gives 400. The existing 409 answers, when the store returns `false`, stay.
- R8. `removeOpenComment` and `resolveComment` in `db/store.ts` call `notify('tasks')` only when `rowCount > 0`.
- R9. `http/bodies.ts` exports `MAX_TEXT = 10_000`. `NewCommentBody.body` and `ResolveProblemBody.instruction` use `z.string().max(MAX_TEXT)`. A longer text gives 400 through `badBody`.
- R10. The `.slice(0, 10000)` calls in `http/comments.ts` and in the `problem/resolve` route are removed.
- R11. In `SpecReview.vue`, each "Resolve" button shows only when the task state is `spec_review`.

## Design

```mermaid
flowchart TD
  A[Error in a route] --> B{statusCode 400..499?}
  B -- yes --> C[Send statusCode and err.message]
  B -- no --> D[Log errorMessage err]
  D --> E[Send 500 'Internal server error.']
```

- Error handler (`server.ts`):
  - `const code = (err as { statusCode?: unknown }).statusCode;`
  - If `Number.isInteger(code) && code >= 400 && code < 500`: `reply.code(code).send({ error: err.message })`.
  - Else: `log('http', \`error: ${errorMessage(err)}\`)` and `reply.code(500).send({ error: 'Internal server error.' })`.
- `parseUuid` uses `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`.
- Comment routes: keep `parseId` for `commentId` inside the `withTask` handler. `withTask` checks the task ID first. Then the state check, then the comment ID check, then the store call.
- The state check message is the same text as in the new comment route. Use one constant for it.
- `checkNewComment` keeps `text.trim()`. The schema checks the length before the trim.

## Tests

In `apps/factory/test/http.test.ts`:

- T1 (R2): change the test "R16": a store method that throws `new Error('db is down')` gives 500 with `{ error: 'Internal server error.' }`. The answer body does not contain "db is down".
- T2 (R1): `POST /api/tasks/1/comments` with the content type `application/json` and the body `{bad` gives 400. A `text/plain` body to the same route gives 415.
- T3 (R3, R4): `/api/runs/abc/events` gives 400 and calls no `getRun`. Change the existing 404 test to use a valid UUID, for example `00000000-0000-0000-0000-000000000000`.
- T4 (R5): add `['DELETE', '/comments/2']` and `['POST', '/comments/2/resolve']` to the test "gives 404 for an unknown task on each route".
- T5 (R6): in the state `coding`, delete and resolve give 409 and the store methods are not called.
- T6 (R7): the test "checks both IDs of the comment routes" stays green.
- T7 (R9): a comment body and an instruction of 10,001 characters give 400. 10,000 characters are accepted.
- T8 (R3): unit tests of `parseUuid`: a valid lower case and upper case UUID, `abc`, an empty string, a number, a UUID with extra characters.

In `apps/factory/test/store.test.ts`:

- T9 (R8): with a fake `rowCount` of 0, `removeOpenComment` and `resolveComment` return `false` and send no `pg_notify`. With `rowCount` 1, they return `true` and send `pg_notify`.

## Out of scope

- Other routes that read query values (for example `after` of the live log).
- The Fastify body size limit.
- A shared error type for the routes.
