## Summary

**Problem**
- A bad task number in the address (for example `/api/tasks/abc`) gives a server error (500), not "bad request" (400). The task page loads slowly, and the live run log can show a line two times.

**Idea**
- One shared check runs before each task route: it refuses a bad task number (400) or an unknown task (404) and gives the task to the route. Each request body gets a fixed shape, checked by zod (the schema library that the factory already uses). The task page asks the database for its parts at the same time, and the live log starts a new file read only after the last read ends.

**What the agent will do**
1. Split the server start in `apps/factory/src/http/server.ts` into "build the routes" and "listen", so that tests can call the routes with no network and no database.
2. Add the shared task check in `apps/factory/src/http/server.ts` and use it in all task routes.
3. Add zod shapes for the "add comment", "approve spec" and "resolve problem" bodies in `apps/factory/src/http/`.
4. Load the task page parts at the same time and stop overlapping log reads in `server.ts` and `apps/factory/src/events/log.ts`.
5. Add route tests in `apps/factory/test/http.test.ts` and record the decision in `docs/DECISIONS.md`.

**Result**
- `/api/tasks/abc`: 500 → 400. Approve with no version: 409 "reload the page" → 400. Live log: a line can repeat → each line shows one time.

**No change**
- The dashboard, the database, the workflow signals, the 404 and 409 texts, and the other routes.

**Risks and assumptions**
- Assumption: the dashboard always sends the spec version as a number (`apps/dashboard/src/api.ts` does).
- Risk: a client with wrongly typed fields now gets 400. Only the dashboard calls this API.

## Goal

Make the task routes of the HTTP server in `apps/factory/src/http/server.ts` check their input, share one task lookup, load the task detail in parallel, and send each live log event one time. Make the routes testable.

## Current behavior

- `taskId(req)` is `Number(req.params.id)` with no check. `GET /api/tasks/abc` sends `NaN` to PostgreSQL. The error handler returns 500.
- 10 routes repeat `store.getTask(taskId(req))` and `reply.code(404).send({ error: 'Task not found.' })`.
- The comment routes `DELETE /api/tasks/:id/comments/:commentId` and `POST .../comments/:commentId/resolve` use `Number(commentId)` with no check.
- The bodies are read as `(req.body ?? {}) as Record<string, unknown>` with manual `typeof` checks:
  - `comments`: `checkNewComment` in `apps/factory/src/http/comments.ts` reads `body`, `version`, `blockId`.
  - `spec/approve`: `Number(body.version)`. A missing version becomes `NaN` and gives 409 "Only the last version ... can be approved".
  - `problem/resolve`: checks `action` and `instruction` by hand.
- `GET /api/tasks/:id` awaits 8 store calls one after the other.
- `GET /api/runs/:runId/events` calls `pump()` each 300 ms in `setInterval`. A new call can start before the last call ends. `LogTail.read` (in `apps/factory/src/events/log.ts`) sets `offset` after an `await`. Two calls at the same time can read the same bytes and send the same event two times.
- `startHttpServer` connects to PostgreSQL (`ChangeHub`) and listens on a port. No test calls the routes.

## Required behavior

- A path `:id` or `:commentId` that is not a positive integer gives 400 before a database call.
- An unknown task gives 404 with the same text as now.
- A body that does not have the schema shape gives 400 with a message.
- The task detail has the same fields as now.
- The live log sends each event one time, in order.

## Requirements

- R1. `GET /api/tasks/abc` returns 400 with `{ error: <text> }`. The store gets no call.
- R2. The task ID check accepts only a string of digits with no leading zero (`^[1-9][0-9]*$`) whose value is a safe integer (`Number.isSafeInteger`). `0`, `-1`, `1.5`, `1e3`, ` 1`, `01` and `99999999999999999999` give 400.
- R3. For a valid ID with no task, each task route that reads the task returns 404 `{ error: 'Task not found.' }`. The routes are: `GET /api/tasks/:id`, `GET /api/tasks/:id/state`, `POST .../stop`, `.../retry`, `.../cancel`, `.../comments`, `.../spec/approve`, `.../spec/request-changes`, `.../problem/resolve`.
- R4. One helper (a Fastify `preHandler` or a wrapper function) does the check of R2 and the lookup of R3, and gives the task to the route. No route calls `store.getTask` itself.
- R5. `DELETE /api/tasks/:id/comments/:commentId` and `POST /api/tasks/:id/comments/:commentId/resolve` check `:id` and `:commentId` with the rule of R2 and return 400 for a bad value. They keep their current 409 behavior for a valid value.
- R6. `POST /api/tasks/:id/comments` uses a zod schema: `version` is a positive integer, `body` is a string, `blockId` is an optional string. A body that does not match gives 400. An empty `body` after trim still gives 400 "Write the comment text.". The other checks of `checkNewComment` (version exists, block exists) stay.
- R7. `POST /api/tasks/:id/spec/approve` uses a zod schema: `version` is a positive integer. A missing or wrong `version` gives 400. A valid version that is not the last one still gives 409.
- R8. `POST /api/tasks/:id/problem/resolve` uses a zod schema: `action` is `'change_spec'` or `'continue'`; `instruction` is an optional string. A wrong `action` gives 400 "Use the action \"change_spec\" or \"continue\".". `continue` with an empty instruction after trim still gives 400. The limit check (409) and the 10000-character cut stay.
- R9. The state check (409) of each route runs after the ID check and the lookup, and before the body check, as now for the state check. A request with a wrong state and a wrong body gives 409.
- R10. `GET /api/tasks/:id` starts the 8 store calls with one `Promise.all`. The response has the same fields and values as now.
- R11. In the live log route, a new read does not start while a read runs. Each event in the file is sent one time, in the order of `seq`.
- R12. `LogTail.read` is safe for calls at the same time: a call that starts while another call runs waits for it (or the two calls share one promise). No byte is read two times.
- R13. A function builds the Fastify app with all routes and does not listen. It takes the store, the Temporal client, the config and a change source for `/api/stream` as arguments. `startHttpServer` uses it and keeps its current signature and behavior.
- R14. The 400 replies have the form `{ error: string }`, as the other errors.

## Design

### App build and start

- Add `buildHttpApp(deps: ServerDeps & { changes: { subscribe(fn): () => void } })` in `apps/factory/src/http/server.ts`. It returns the Fastify instance and does not call `listen`. It registers the routes, the static files, and the error handler.
- `startHttpServer(deps)` creates and starts `ChangeHub`, calls `buildHttpApp({ ...deps, changes: hub })`, and listens. `main.ts` does not change.

### Task lookup

```mermaid
flowchart LR
  req["Request /api/tasks/:id/..."] --> idcheck{"ID is a positive safe integer?"}
  idcheck -- no --> r400["400"]
  idcheck -- yes --> lookup["store.getTask(id)"]
  lookup -- null --> r404["404 Task not found."]
  lookup -- task --> route["route handler with the task"]
```

- Add `parseId(value: unknown): number | null` (R2). Put it in `apps/factory/src/http/params.ts`, so that a unit test can call it.
- Add a `preHandler` `loadTask` that calls `parseId(req.params.id)` and `store.getTask`, and sets `req.task` (Fastify `decorateRequest('task', null)`, with a TypeScript module augmentation). Or use a wrapper `withTask(handler)`. The agent selects one. Both satisfy R4.
- Register it on the routes of R3 with the `preHandler` route option.
- The comment routes of R5 call `parseId` for both parameters and do not look up the task, as now.

### Body schemas

- Put the zod schemas in `apps/factory/src/http/bodies.ts`: `NewCommentBody`, `ApproveSpecBody`, `ResolveProblemBody`.
- Each route calls `schema.safeParse(req.body ?? {})`. On failure, it returns 400 with a short text. For `action`, the text is the current one.
- Change `checkNewComment` to take the parsed body type (`{ version: number; body: string; blockId?: string }`) in place of `Record<string, unknown>`. Keep the trim, the empty text check, the version check, the block check, and the cut to 10000 characters.
- Use zod, not Fastify JSON schemas: the factory already uses zod for `config.ts` and `pipeline/load.ts`, and the parsed type comes from the schema.

### Task detail

- Replace the 8 `await` calls with one `Promise.all` of `listTaskRepos`, `listRuns`, `checkpointVersion`, `latestSpec`, `listSpecVersions`, `listComments`, `listProblems`, `getTaskExtra`. Build the same object.

### Live log

- In `LogTail.read`, keep a promise of the running read. A new call chains after it (`this.pending = this.pending.then(() => this.readOnce())`). So all reads run one after the other.
- In the route, add an `inFlight` flag: the timer skips a tick while `pump()` runs. Clear the timer also when `pump()` rejects, and end the stream.

### Decision record

- Add to `docs/DECISIONS.md`: the HTTP routes check the path IDs and the bodies (zod) and return 400; `buildHttpApp` builds the app with no listen for the route tests.

## Tests

New file `apps/factory/test/http.test.ts`. It calls `buildHttpApp` with a fake store (an object with only the used methods, cast to `Store`), a fake Temporal client that records the signals, a fake change source, and a config with a missing `dashboardDir`. It uses `app.inject`.

- T1 (R1, R2): `GET /api/tasks/abc`, `/0`, `/-1`, `/1.5`, `/01`, `/99999999999999999999` give 400; the fake store records no `getTask` call.
- T2 (R3, R4): for each route of R3, a valid ID with no task gives 404 `Task not found.`.
- T3 (R5): `DELETE /api/tasks/1/comments/abc` and `POST /api/tasks/abc/comments/1/resolve` give 400.
- T4 (R6): comments with `version: 'x'`, no `body`, `body: 5` give 400; a valid body saves a comment with author `you`.
- T5 (R7): approve with no version or `version: 'abc'` gives 400; an old version gives 409; the last version sends the approve signal.
- T6 (R8): resolve with `action: 'x'` gives 400; `continue` with a blank instruction gives 400; `change_spec` at the limit gives 409; a valid `continue` sends the signal with the trimmed instruction.
- T7 (R9): approve in a state other than `spec_review` with a wrong body gives 409.
- T8 (R10): `GET /api/tasks/1` returns all fields of the detail. A fake store whose calls wait 50 ms each finishes in less than 8 × 50 ms (the calls run in parallel).
- T9 (R11, R12): unit test in `apps/factory/test/events.test.ts`: write lines to a temp file, call `tail.read()` two times without await, then append more and read again. Each event appears one time in total.
- T10 (R2): `parseId` unit cases of R2.
- R13 is tested by all tests of `http.test.ts`: they use `buildHttpApp` with no port and no database.
- Keep the current tests of `checkNewComment` in `comments.test.ts` green; change their input to the new parsed type where needed.
- `pnpm -r typecheck` and `pnpm -r test` pass.

## Out of scope

- Login and permissions of the routes.
- Schemas for the query strings of `/api/reports/flow` and `/api/runs/:runId/events`.
- Response schemas and OpenAPI.
- The dashboard code.
- Tests that need a real PostgreSQL or Temporal.
