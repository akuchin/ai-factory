## Summary

`apps/factory/src/http/server.ts` has 751 lines and one function registers all 24 routes. The HTTP handlers of the task actions check the task state and send Temporal signals themselves, so no test can call these rules without Fastify.
The solution has two steps, in this order:

1. `routes-split`: move the routes, with no change of behavior, to modules in `apps/factory/src/http/routes/`. Move `ChangeHub` and the SSE helper out of `server.ts`. After this story, `server.ts` has less than 200 lines.
2. `task-commands`: add the `TaskCommands` service in `apps/factory/src/commands/task-commands.ts` for the 8 task actions, with unit tests and a fake Temporal client. The routes call the service and do not send signals.

Story 2 depends on story 1, because it changes the route modules that story 1 makes. A pure move and a new service are two different reviews, so each PR stays small and clear.
`temporal/workflows.ts` does not change in this epic.

```mermaid
graph TD
  routes-split["routes-split: route modules by resource"] --> task-commands["task-commands: TaskCommands service"]
```

## Story 1: routes-split — Move the routes of `server.ts` to modules by resource

Goal: `server.ts` keeps only the creation of Fastify, the auth hooks, `withTask`, and the calls of `register`. No URL, body, reply, or status code changes.

Changes:
- Add `apps/factory/src/http/routes/` with `tasks.ts`, `spec.ts`, `comments.ts`, `epic.ts`, `runs.ts` (run events and `/api/stream`), `reports.ts`, `runners.ts` (runners and repositories). Each exports `register(app, ctx)`.
- Add a `RouteContext` type (for example in `http/routes/context.ts`): `store`, `temporal`, `holder`, `translator`, `withTask`, `badBody`, `authorOf`, `approvalOf`, `oidc`, `changes`, `recheckRepositories`.
- Move `ChangeHub`, `ListenClient`, `ChangeHubOptions` to `http/change-hub.ts`, and `sse()` to `http/sse.ts`. `server.ts` re-exports `ChangeHub`, `ChangeSource`, and `ListenClient`, so the imports in the tests and `main.ts` do not change.
- Move the handler code without changes. The signals stay in the route modules in this story.

Acceptance:
- `server.ts` has less than 200 lines and calls no `app.get/post/delete` for tasks, spec, comments, or epic.
- `test/http.test.ts`, `test/route-access.test.ts`, `test/auth.test.ts`, `test/settings.test.ts`, and `test/change-hub.test.ts` pass with no change.
- Typecheck, lint, and all tests pass.

## Story 2: task-commands — Add the `TaskCommands` service for the task actions

Goal: the rules of each task action are in one module that a test can call without Fastify. Only this module sends signals from the HTTP layer.

Changes:
- Add `apps/factory/src/commands/task-commands.ts` with `stop`, `retry`, `cancel`, `approveSpec`, `answerQuestions`, `requestChanges`, `epicAction`, `resolveProblem`. Each takes the task, the user (or approval/author data), and the parsed input. It checks the state, saves data in `store` if necessary, and sends the signal.
- Result type: `{ ok: true, ... }` or a typed error `{ kind: 'conflict' | 'bad_input', error: string }`. The route maps `conflict` to 409 and `bad_input` to 400 with the same text as now.
- Body parsing with zod stays in the routes (the reply of `badBody`).
- A comment in `task-commands.ts` tells that the workflow signal handlers check the state again, because a signal can come late, after the state changed.
- Change the routes in `http/routes/tasks.ts`, `spec.ts`, `epic.ts` to call the service. Add the service to the route context.
- Add `test/task-commands.test.ts`: each action in an allowed state and in a wrong state, with a fake Temporal client that records the signals and a fake store.

Acceptance:
- `grep "\.signal(" apps/factory/src/http` finds nothing.
- `test/http.test.ts` and `test/route-access.test.ts` pass with no change.
- `test/task-commands.test.ts` covers the 8 actions, allowed and wrong state, with no Fastify.
- `git diff` shows no change in `apps/factory/src/temporal/workflows.ts`.
