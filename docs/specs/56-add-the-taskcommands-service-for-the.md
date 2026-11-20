## Summary

**Problem**
- The rules of the eight task actions of the dashboard (stop, retry, cancel, approve, answer, request changes, epic and problem decisions) are inside the web handlers, which also send the messages to the workflow. A test of these rules must start the web server.

**Idea**
- We move the rules of the eight actions to one new module. A web handler only reads the request body, calls the module, and changes the result of the module to a web reply.
- The module returns "done" or a typed error ("conflict" or "bad input") with the same text as now. A test calls the module directly with a fake workflow client and a fake database.

**What the agent will do**
1. Add the module `apps/factory/src/commands/task-commands.ts` with one function for each of the eight actions, with the state checks, the saves, and the messages to the workflow from the current handlers.
2. Create the module in `apps/factory/src/http/server.ts` and give it to the route modules through the shared route context.
3. Change the handlers in `http/routes/tasks.ts`, `spec.ts`, and `epic.ts` to call the module and send its result as the reply.
4. Add a unit test `apps/factory/test/task-commands.test.ts` for each action in an allowed state and in a wrong state, with no web server.
5. Record the decision in `docs/DECISIONS.md` and update the HTTP server row in `docs/ARCHITECTURE.md`.

**Result**
- Rules in the web handlers → rules in one module that a test calls directly. The dashboard and the API: no visible change.

**No change**
- The URLs, the request bodies, the replies, the status codes, the error texts, and the access rules.
- The workflow and its checks of the messages. The workflow still checks again, because a message can arrive after the task state changed.
- The comment, translation, run, report, and runner routes.

**Risks and assumptions**
- Some handlers check the task state before they read the body. To keep the same reply for a wrong state with a wrong body, the module also gives a separate state check that the handler calls before it reads the body.
- The reading of the request body stays in the handlers, as the issue asks.

## Goal

The rules of each task action are in one module, `apps/factory/src/commands/task-commands.ts`, that a test can call with no Fastify. Only this module sends Temporal signals from the HTTP layer.

## Current behavior

The story `routes-split` is merged. The routes are in `apps/factory/src/http/routes/`. Eight handlers check the task and call `temporal.workflow.getHandle(task.workflowId).signal(...)` directly:

| Route | File | Checks now (in this sequence) | Signal |
|---|---|---|---|
| `POST /api/tasks/:id/stop` | `routes/tasks.ts` | state in `STOPPABLE_STATES`, else 409 `A task in the state "<s>" cannot stop.` | `stopSignal` |
| `POST /api/tasks/:id/retry` | `routes/tasks.ts` | state in `RETRYABLE_STATES`, else 409 `... cannot retry.` | `retrySignal` |
| `POST /api/tasks/:id/cancel` | `routes/tasks.ts` | state in `CANCELLABLE_STATES`, else 409 `... cannot be cancelled.` | `cancelSignal` |
| `POST /api/tasks/:id/problem/resolve` | `routes/tasks.ts` | state `needs_spec_change` (409) → body parse (400, special text for a wrong `action`) → `continue` needs an instruction (400) → `change_spec` under `maxSpecChanges` (409) | `resolveProblemSignal` |
| `POST /api/tasks/:id/spec/approve` | `routes/spec.ts` | state `spec_review` (409) → body parse (400) → version is the last (409) | `approveSpecSignal` with `approvalOf(req)` |
| `POST /api/tasks/:id/spec/answers` | `routes/spec.ts` | state `spec_review` (409) → body parse (400) → last version (409) → version exists (409) → `checkAnswers` (400 or 409) → save answers and comments → `approveSpec` if all answers are recommended and no open comment, else `requestChanges` | two signals |
| `POST /api/tasks/:id/spec/request-changes` | `routes/spec.ts` | state `spec_review` (409) → one or more open comments (409) | `requestChangesSignal` |
| `POST /api/tasks/:id/epic/action` | `routes/epic.ts` | kind `epic` (409) → state `epic_blocked` or `stories_running` (409) → body parse (400) → `skip`/`restart` need a key (400) → build `EpicAction` | `epicActionSignal` |

The signal handlers in `createRuntime()` (`temporal/workflows.ts`) check the state again.

## Required behavior

- A new module `TaskCommands` holds the checks, the saves, and the signals of the eight actions.
- The routes parse the body with zod, call the module, and change its result to the reply. The routes call no `.signal(`.
- Each reply (status code, body, text) and each signal (name, argument) is the same as now, also for the sequence of the checks: a wrong state with a wrong body gives the state error, as now.

## Requirements

- R1. `apps/factory/src/commands/task-commands.ts` exports a function `createTaskCommands(deps)` (or a class) with the methods `stop`, `retry`, `cancel`, `approveSpec`, `answerQuestions`, `requestChanges`, `epicAction`, and `resolveProblem`.
- R2. Each method returns `Promise<CommandResult<T>>`, where `CommandResult<T> = ({ ok: true } & T) | { ok: false; kind: 'conflict' | 'bad_input'; error: string }`. `answerQuestions` returns `{ ok: true, approved: boolean }` on success. The other methods return `{ ok: true }`.
- R3. Each method does the checks of the table in "Current behavior" (except the body parse) in the same sequence, with the same error texts. A 409 check gives `conflict`. A 400 check gives `bad_input`. For `checkAnswers`, status 409 gives `conflict` and status 400 gives `bad_input`.
- R4. Each method sends the same signal with the same argument as now, only when all checks pass. A method that returns an error sends no signal and saves nothing.
- R5. `answerQuestions` saves the answers and the comments in `store` before the signal, as now.
- R6. The module exports a state check `precheck(action, task)` for the actions that check the state before the body parse now (`approveSpec`, `answerQuestions`, `epicAction`, `resolveProblem`). It returns the error of the state check (for `epicAction`, also of the kind check), or `null`. Each method also does this check itself, so a direct call in a wrong state returns `conflict`.
- R7. The module depends only on narrow interfaces: the `Store` methods that it uses (`Pick<Store, ...>`) and a client type with `workflow.getHandle(id).signal(def, arg?)`. It does not import Fastify.
- R8. A comment in `task-commands.ts` tells that the workflow signal handlers check the state again, because a signal can arrive after the state changed, so these checks only give a fast and clear reply to the user.
- R9. `RouteContext` (`http/routes/context.ts`) has a new field `commands`. `createServer` in `http/server.ts` makes it from `store` and `temporal`. The deps of `createServer` do not change.
- R10. The routes in `routes/tasks.ts`, `routes/spec.ts`, and `routes/epic.ts` call `ctx.commands`. A shared helper changes an error result to a reply: `conflict` → 409, `bad_input` → 400, body `{ error }`. A success result is the reply body with no change (`{ ok: true }` or `{ ok: true, approved }`).
- R11. The body parse and the `badBody` reply stay in the routes. The special 400 text `Use the action "change_spec" or "continue".` stays in the route of `problem/resolve`.
- R12. `grep "\.signal(" apps/factory/src/http` finds nothing. The routes do not import the signal definitions from `temporal/workflows.ts`.
- R13. `apps/factory/src/temporal/workflows.ts`, `test/http.test.ts`, and `test/route-access.test.ts` have no change, and the two tests pass.
- R14. `test/task-commands.test.ts` checks each of the eight methods in an allowed state (the signal and its argument are recorded) and in a wrong state (`conflict`, no signal), with a fake client and a fake store, and with no Fastify.
- R15. `docs/DECISIONS.md` has a new section for `TaskCommands`. `docs/ARCHITECTURE.md` tells that the HTTP server sends the actions through `TaskCommands`.

## Design

```mermaid
sequenceDiagram
  participant D as Dashboard
  participant R as Route (http/routes)
  participant C as TaskCommands
  participant S as Store
  participant W as Temporal workflow
  D->>R: POST /api/tasks/:id/spec/approve
  R->>C: precheck(approveSpec, task)
  C-->>R: null or conflict
  R->>R: zod parse of the body (400 badBody)
  R->>C: approveSpec(task, version, approval)
  C->>S: latestSpec(task.id)
  C->>W: signal approveSpec
  C-->>R: ok or error kind
  R-->>D: 200, 409, or 400
```

Module `apps/factory/src/commands/task-commands.ts`:

```ts
export type CommandError = { ok: false; kind: 'conflict' | 'bad_input'; error: string };
export type CommandResult<T = object> = ({ ok: true } & T) | CommandError;

export interface SignalClient {
  workflow: { getHandle(workflowId: string): { signal(def: SignalDefinition<any>, ...args: any[]): Promise<void> } };
}

export function createTaskCommands(deps: {
  store: Pick<Store, 'latestSpec' | 'getSpecVersion' | 'saveAnswers' | 'addComment' | 'openComments' | 'getTaskExtra'>;
  temporal: SignalClient;
}) {
  return {
    precheck(action: 'approveSpec' | 'answerQuestions' | 'epicAction' | 'resolveProblem', task: Task): CommandError | null,
    stop(task): Promise<CommandResult>,
    retry(task): Promise<CommandResult>,
    cancel(task): Promise<CommandResult>,
    approveSpec(task, input: { version: number }, approval: { user?: ApprovalUser }): Promise<CommandResult>,
    answerQuestions(task, input: AnswerQuestionsBody data, author, approval): Promise<CommandResult<{ approved: boolean }>>,
    requestChanges(task): Promise<CommandResult>,
    epicAction(task, input: EpicActionBody data): Promise<CommandResult>,
    resolveProblem(task, input: { action: 'change_spec' | 'continue'; instruction?: string | null }): Promise<CommandResult>,
  };
}
export type TaskCommands = ReturnType<typeof createTaskCommands>;
```

- The exact parameter types come from `z.infer` of the bodies in `http/bodies.ts`, or from equal types in the module. The agent can select. The module must not import Fastify.
- `answerQuestions` gets the author (`authorOf(req)`) and the approval (`approvalOf(req)`) from the route, because these read the request.
- The comment `// Open comments of the person also go to the revision...` moves with its code.
- Route helper, for example in `http/routes/context.ts` or a new `http/routes/reply.ts`: `sendResult(reply, result)` sends 409 or 400 with `{ error }` for an error, else returns the result.
- `server.ts`: `const commands = createTaskCommands({ store, temporal })`, added to `ctx`. `http.test.ts` gives its fake `temporal` and store to `createServer`, so the signals still reach its recorder.
- The `badBody` reply and the zod schemas stay in `http/server.ts` and `http/bodies.ts`.

## Tests

- `test/task-commands.test.ts` (new), with a fake client that records `{ name, arg }` of each signal and a fake store object:
  - `stop`, `retry`, `cancel`: an allowed state sends the signal; a wrong state returns `conflict` with the current text and sends no signal.
  - `approveSpec`: last version in `spec_review` sends `approveSpec` with the version and the user; another version returns `conflict`; a wrong state returns `conflict`.
  - `answerQuestions`: all recommended answers and no open comment save the answers and send `approveSpec` (`approved: true`); another answer sends `requestChanges` (`approved: false`); a wrong state and a wrong answer return an error and save nothing.
  - `requestChanges`: with an open comment sends the signal; with no comment and in a wrong state returns `conflict`.
  - `epicAction`: `skip` with a key sends `{ action: 'skip', key }`; with no key returns `bad_input`; a non-epic task or a wrong state returns `conflict`.
  - `resolveProblem`: `continue` with an instruction sends it trimmed; `continue` with no instruction returns `bad_input`; `change_spec` at the limit returns `conflict`; a wrong state returns `conflict`.
  - `precheck` returns the state error for a wrong state and `null` for an allowed state.
- `test/http.test.ts` and `test/route-access.test.ts` run with no change and pass.
- `pnpm` type check and lint of the factory pass. `grep "\.signal(" apps/factory/src/http` finds nothing.

## Out of scope

- A change of the workflow code or of its signal checks (`temporal/workflows.ts`).
- A change of the URLs, the bodies, the replies, or the access rules.
- Other routes that write data with no signal (comments, translations, settings).
- A move of `checkAnswers` out of `http/comments.ts`. The module imports it from there.
