## Summary

**Problem**
- The file of the factory web server has 751 lines. One function holds all 24 web routes (tasks, spec review, comments, epic, logs, reports, runners). Each new feature makes this file longer, and a change in one area is hard to find and review.

**Idea**
- We cut the file into small modules, one for each resource (tasks, spec, comments, epic, run logs, reports, runners). Each module adds its routes to the same server.
- The modules get the shared parts (database access, workflow client, access check, translator) from one object. The handler code moves with no change, so the API behaves the same, and the current tests prove it.

**What the agent will do**
1. Add a type for the shared parts of the routes in `apps/factory/src/http/routes/context.ts`, so that each module gets the same dependencies.
2. Move the handlers from `apps/factory/src/http/server.ts` to seven modules in `apps/factory/src/http/routes/`, with no change of the handler code.
3. Move the live database listener (the source of the board updates) to `http/change-hub.ts` and the event-stream helper to `http/sse.ts`, and re-export the listener from `server.ts`, so that the tests and the start code keep their imports.
4. Reduce `server.ts` to the server creation, the login hooks, the task access check, and the calls of the modules.
5. Record the new layout of the routes in `docs/DECISIONS.md` and update the file names in `docs/ARCHITECTURE.md`.

**Result**
- Before: one file of 751 lines with all routes. After: a server file of less than 200 lines and one short file for each resource.
- The dashboard and the API: no visible change.

**No change**
- The URLs, the request bodies, the replies, the status codes, and the access rules.
- The workflow code and the signals. The routes still send the signals themselves. The next story of the epic moves them to a separate service.
- The settings routes. They are already in their own module.

**Risks and assumptions**
- The health and the config routes stay in the server file: they are two lines each and belong to no resource.
- The problem decision route goes to the task module, with stop, retry, and cancel, because the plan has no module for problems.
- The modules are plain functions, not Fastify plugins, so the login hooks and the error handler apply to them as now.

## Goal

Make `apps/factory/src/http/server.ts` small. Put the routes of each resource in its own module. Keep the behavior of the HTTP API exactly the same. Prepare the route modules for the next story (`task-commands`), which removes the signal calls from the routes.

## Current behavior

- `buildHttpApp()` in `apps/factory/src/http/server.ts` (751 lines) registers 24 routes with `app.get`, `app.post`, and `app.delete`.
- The same file holds `ChangeHub`, `ChangeHubOptions`, `ListenClient`, `ChangeSource`, the `sse()` helper, `withTask`, `badBody`, `authorOf`, `approvalOf`, `sameUser`, `visible`, `commentRoute`, and the constant `COMMENTS_ONLY_IN_REVIEW`.
- `http/comments.ts`, `http/epic.ts`, and `http/bodies.ts` hold helpers and body schemas. `http/settings.ts` already registers the settings routes with `registerSettingsRoutes()`.
- `main.ts` imports `startHttpServer`. The tests import `buildHttpApp`, `ChangeSource`, `ChangeHub`, and `ListenClient` from `src/http/server`.

## Required behavior

- Each route has the same method, URL, access check, body check, reply, and status code as now.
- The routes are in modules in `apps/factory/src/http/routes/`. `server.ts` registers no task, spec, comment, epic, run, report, runner, or repository route itself.
- The imports of `main.ts` and of the tests do not change.

## Requirements

- R1. `apps/factory/src/http/server.ts` has less than 200 lines.
- R2. `server.ts` contains no `app.get`, `app.post`, or `app.delete` call for a URL that starts with `/api/tasks`, `/api/runs`, `/api/stream`, `/api/reports`, `/api/runners`, or `/api/repositories`. Only `/api/health` and `/api/config` stay in `server.ts`.
- R3. The folder `apps/factory/src/http/routes/` has the modules `tasks.ts`, `spec.ts`, `comments.ts`, `epic.ts`, `runs.ts`, `reports.ts`, and `runners.ts`. Each one exports a function `register(app: FastifyInstance, ctx: RouteContext): void`.
- R4. `apps/factory/src/http/routes/context.ts` exports the type `RouteContext` with the fields `store`, `temporal`, `holder`, `translator`, `oidc`, `changes`, `recheckRepositories`, `withTask`, `badBody`, `authorOf`, `approvalOf`, `sameUser`, and `visible`.
- R5. `ChangeHub`, `ChangeHubOptions`, `ChangeSource`, and `ListenClient` are in `apps/factory/src/http/change-hub.ts`. `sse()` is in `apps/factory/src/http/sse.ts`.
- R6. `server.ts` exports `buildHttpApp`, `startHttpServer`, `ServerDeps`, `ChangeSource`, `ChangeHub`, and `ListenClient`. The imports in `src/main.ts` and in `test/` have no change.
- R7. The handler bodies have no change of logic, text of error messages, or status codes. The routes in `routes/` still call `temporal.workflow.getHandle(...).signal(...)` as now.
- R8. These test files pass with no change: `test/http.test.ts`, `test/route-access.test.ts`, `test/auth.test.ts`, `test/settings.test.ts`, `test/change-hub.test.ts`.
- R9. `npm run typecheck`, the lint of the repository (Biome), and all tests pass.
- R10. `apps/factory/src/temporal/workflows.ts` has no change.
- R11. `docs/DECISIONS.md` has a new entry about the route modules and `RouteContext`. The reference to `withTask` in `server.ts` in `docs/DECISIONS.md` stays correct. `docs/ARCHITECTURE.md` names the route modules in the HTTP server node or its text.

## Design

### Files

| File | Content |
|---|---|
| `http/server.ts` | `ServerDeps`, re-exports, `buildHttpApp()`: Fastify, `setupAuth`, `oidc`, `sameUser`, `visible`, `authorOf`, `approvalOf`, `withTask`, `badBody`, `/api/health`, `/api/config`, the `register` calls, `registerSettingsRoutes`, the static dashboard, the not-found handler, the error handler. `startHttpServer()`. |
| `http/change-hub.ts` | `ChangeSource`, `ListenClient`, `ChangeHubOptions`, `ChangeHub` (moved with no change). `ChangeSource` moves here too, so that `routes/context.ts` imports it with no import cycle through `server.ts`. `server.ts` re-exports it. |
| `http/sse.ts` | `export function sse(reply, req)` (moved with no change). |
| `http/routes/context.ts` | `RouteContext` type. |
| `http/routes/tasks.ts` | `GET /api/tasks`, `GET /api/tasks/:id`, `GET /api/tasks/:id/state`, `POST /api/tasks/:id/stop`, `/retry`, `/cancel`, `POST /api/tasks/:id/problem/resolve`. |
| `http/routes/spec.ts` | `GET /api/tasks/:id/spec/:version/translation`, `POST /api/tasks/:id/spec/approve`, `/spec/answers`, `/spec/request-changes`. |
| `http/routes/comments.ts` | `POST /api/tasks/:id/comments`, `POST /api/tasks/:id/comments/translate`, `DELETE /api/tasks/:id/comments/:commentId`, `POST /api/tasks/:id/comments/:commentId/resolve`, the local `commentRoute` helper, and `COMMENTS_ONLY_IN_REVIEW`. |
| `http/routes/epic.ts` | `POST /api/tasks/:id/epic/action`. |
| `http/routes/runs.ts` | `GET /api/runs/:runId/events`, `GET /api/stream`. |
| `http/routes/reports.ts` | `GET /api/reports/flow`. |
| `http/routes/runners.ts` | `GET /api/runners`, `GET /api/repositories`, `POST /api/repositories/recheck`. |

The existing helper modules `http/comments.ts` (`checkNewComment`, `checkAnswers`) and `http/epic.ts` (`epicDetail`, `storyDetail`) stay where they are. The route modules import them.

### RouteContext

```ts
export interface RouteContext {
  store: Store;
  temporal: Client;
  holder: ConfigHolder;
  translator: Translator | null;
  oidc: boolean;
  changes: ChangeSource;
  recheckRepositories: () => Promise<void>;
  withTask: WithTask;
  badBody: (reply: FastifyReply, error: z.ZodError) => FastifyReply;
  authorOf: (req: FastifyRequest) => { author: string; authorProvider?: string; authorSub?: string };
  approvalOf: (req: FastifyRequest) => { user?: ApprovalUser };
  sameUser: (user: User, id: { providerId: string; sub: string }) => boolean;
  visible: (user: User) => (repo: string) => boolean;
}
```

`WithTask` is the type of the current `withTask` function: `(action, handler) => (req, reply) => Promise<unknown>`. The agent can export it from `context.ts`. The exact return types can follow the inferred types of the current code.

`sameUser` and `visible` are in the context because `GET /api/tasks/:id`, `DELETE .../comments/:commentId`, `GET /api/tasks`, `GET /api/repositories`, and `GET /api/reports/flow` use them.

### Registration

```mermaid
flowchart LR
  S["server.ts buildHttpApp"] --> A["setupAuth and withTask"]
  A --> C["RouteContext"]
  C --> T["routes/tasks.ts"]
  C --> P["routes/spec.ts"]
  C --> M["routes/comments.ts"]
  C --> E["routes/epic.ts"]
  C --> R["routes/runs.ts"]
  C --> F["routes/reports.ts"]
  C --> N["routes/runners.ts"]
  S --> G["settings.ts"]
  S --> D["static dashboard and error handler"]
```

- `buildHttpApp()` makes the context object and calls each `register(app, ctx)` as a plain function, not with `app.register()`. A Fastify plugin makes a new encapsulation context; a plain call keeps the routes in the root context, so the auth hooks of `setupAuth`, the not-found handler, and the error handler apply as now.
- The calls come after `/api/health` and `/api/config`, and before `registerSettingsRoutes` and the static dashboard, as the current order.
- Move the existing comments (for example the comment on `withTask`, on the reconnect with `Last-Event-ID`, on the open comments in `/spec/answers`, on the hidden repository in the report route) with their code. Do not add comments that repeat the code.

### Documentation

- `docs/DECISIONS.md`: add one entry: the HTTP routes are in `apps/factory/src/http/routes/`, one module for each resource, each with `register(app, ctx)`; `server.ts` keeps Fastify, auth, `withTask`, and the registration; a module is a plain function and not a Fastify plugin, for the reason above.
- `docs/ARCHITECTURE.md`: change the HTTP server node text to name `http/server.ts` and `http/routes/`.

## Tests

- Run the existing tests with no change: `test/http.test.ts`, `test/route-access.test.ts`, `test/auth.test.ts`, `test/settings.test.ts`, `test/change-hub.test.ts`. They check the URLs, the access rules, the bodies, the status codes, and the replies. They prove R2, R6, R7, and R8.
- `wc -l apps/factory/src/http/server.ts` gives less than 200 (R1).
- `grep -nE "app\.(get|post|delete)\('/api/(tasks|runs|stream|reports|runners|repositories)" apps/factory/src/http/server.ts` finds nothing (R2).
- `git diff --stat` shows no change in `apps/factory/src/temporal/workflows.ts` and in `apps/factory/test/` (R8, R10).
- Typecheck, lint, and the full test suite pass (R9).
- No new test is necessary: the change moves code with no change of behavior.

## Out of scope

- The `TaskCommands` service and the removal of the signal calls from the routes. This is the story `task-commands`.
- A change of the workflow signal handlers.
- A change of the settings routes, the auth module, or the body schemas.
- A change of the URLs, the reply formats, or the error texts.
