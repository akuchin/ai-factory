## Summary

**Problem**
- With login on, each logged-in person sees all tasks of all repositories and can approve, stop, or recheck, whatever their roles are.

**Idea**
- The login already puts the person and their roles in the session, and a rights check already tells if a role can view, approve, or administer a repository. Each API route now asks this check about the repository of the task before it works. Lists and the flow report keep only the visible repositories. A hidden task gives "not found", so nobody learns that it exists.

**What the agent will do**
1. Add the rights check to the task helper in `apps/factory/src/http/server.ts`: "not found" for a hidden task, "forbidden" for a viewer on an approver action.
2. Filter the task list, the repository list, and the epic and story details in `server.ts` and `apps/factory/src/http/epic.ts`.
3. Let the flow report query in `apps/factory/src/db/store.ts` take a list of repositories, so the report counts only visible tasks.
4. Check the task of a run before its live log starts, and permit the repository recheck only to an admin.
5. Add route tests with test users of different roles, logged in through a local test login server.

**Result**
- Before: each logged-in person sees and changes all tasks → after: only own repositories; viewers comment and answer, approvers also approve and control tasks, only admins recheck. With no login: no change.

**No change**
- The login, the session, the "log in first" answer, the origin check, the dashboard buttons (story `dashboard-login`), the comment author and approver name (story `audit-user`).

**Risks and assumptions**
- Only the main repository of a task decides the rights; other repositories that the task changes add no check.
- Until the store records the comment author, only an approver can delete a comment.
- A flow report for a hidden repository gives the same error as for an unknown repository.

## Goal

The server enforces the table of rights of epic #17 on each API route. The story `oidc-login` (merged) gives the session, `requestUser(req)`, the `401` for no session, and the `Origin` check. The story `access-config` (merged) gives `can(user, action, repo, config)` in `apps/factory/src/http/access.ts`.

## Current behavior

- `apps/factory/src/http/server.ts` does not call `requestUser()` or `can()`. Each user with a session can call each route.
- `GET /api/tasks` returns `store.listTasks()` for all repositories. `GET /api/repositories` returns all repositories. `GET /api/reports/flow` counts all tasks, or the tasks of `?repo=`.
- `withTask()` gives `400` for a bad ID and `404` for no task. It has no rights check.
- `GET /api/runs/:runId/events` reads the run and streams the log with no check of the task.
- `epicDetail()` and `storyDetail()` in `apps/factory/src/http/epic.ts` show all stories and the epic title with no check.
- `store.flowFacts(repo: string | null, from, to)` filters one repository or none.

## Required behavior

| Route | Who | No right |
|---|---|---|
| `GET /api/tasks`, `GET /api/reports/flow`, `GET /api/repositories` | each user | filtered list |
| `GET /api/tasks/:id`, `GET /api/tasks/:id/state`, `GET /api/runs/:runId/events` | viewer | `404` |
| `POST /api/tasks/:id/comments`, `POST .../comments/:commentId/resolve`, `POST /api/tasks/:id/spec/answers` | viewer | `404` |
| `DELETE /api/tasks/:id/comments/:commentId` | approver | `404` (no view), `403` (viewer) |
| `POST .../spec/approve`, `.../spec/request-changes`, `.../stop`, `.../retry`, `.../cancel`, `.../epic/action`, `.../problem/resolve` | approver | `404` (no view), `403` (viewer) |
| `GET /api/runners`, `GET /api/config`, `GET /api/stream`, `GET /api/me` | each user | — |
| `POST /api/repositories/recheck` | admin | `403` |
| `GET /api/health`, `/api/auth/*` | no login | — |

In the `none` mode, `requestUser()` gives `NONE_USER` and `can()` gives `true`. Thus all routes work as now.

## Requirements

- R1. `GET /api/tasks` returns only the tasks where `can(user, 'view', task.repo)` is true.
- R2. `GET /api/repositories` returns only the repositories where `can(user, 'view', repo)` is true.
- R3. `GET /api/reports/flow` with no `repo` counts only the tasks and the open PRs of the visible repositories. An admin and the `none` mode count all repositories, as now. A user with no visible repository gets a report with no tasks.
- R4. `GET /api/reports/flow?repo=X` gives `400` with the current "is not in factory.yaml" message when the user cannot view `X`.
- R5. Each route under `/api/tasks/:id` gives `404` "Task not found." when the task exists and the user cannot view its repository. The reply is equal to the reply for a task that does not exist.
- R6. Each approver route of the table gives `403` when the user can view but cannot approve the repository of the task. The check is before the state checks (`409`) and the body checks (`400`).
- R7. A viewer gets a normal reply from `GET /api/tasks/:id`, `GET /api/tasks/:id/state`, `POST .../comments`, `POST .../comments/:commentId/resolve`, and `POST .../spec/answers`.
- R8. `GET /api/runs/:runId/events` gives `404` "Run not found." when the user cannot view the repository of the task of the run. It starts no stream in this case.
- R9. `POST /api/repositories/recheck` gives `403` to a user who is not an admin, and does not call `recheckRepositories()`.
- R10. In the detail of an epic, a story task of a repository that the user cannot view is not shown: a plan story shows no task data (as a story with no task), and a fix story is not in the list.
- R11. In the detail of a story, `story` is `null` when the user cannot view the repository of the epic.
- R12. With no `authProviders`, all current tests in `apps/factory/test` pass with no change of their expectations.

## Design

### Task routes (`server.ts`)

- Change `withTask` to `withTask(action: Action, handler)`. After `store.getTask(id)`:
  1. `const user = requestUser(req)`.
  2. If `!can(user, 'view', task.repo, config)`: `404` "Task not found.".
  3. If `action !== 'view'` and `!can(user, action, task.repo, config)`: `403` "You cannot do this action on this repository.".
  4. Call the handler with the task and the user (`handler(task, req, reply, user)`), so the epic detail can filter.
- `commentRoute` gets the action too: `'approve'` for the delete, `'view'` for the resolve.
- Approver routes use `withTask('approve', ...)`. Viewer routes use `withTask('view', ...)`.

### Lists

- `const visible = (user: User) => (repo: string) => can(user, 'view', repo, config)`.
- `GET /api/tasks`: filter `store.listTasks()` by `visible(user)(t.repo)`.
- `GET /api/repositories`: filter `store.listRepositories()` the same way.

### Flow report

- Change `store.flowFacts(repo: string | null, ...)` to `flowFacts(repos: string[] | null, ...)`. `null` means all repositories. SQL: `($1::text[] is null or t.repo = any($1))` in the tasks query and in the open PR query.
- Server: if `q.repo` is set and (not in `factory.yaml` or not visible): `400` with the current message. `repos` is `[q.repo]` when set. With no `q.repo`: `null` when `can(user, 'admin', null, config)`; else the list of the visible repositories of `config.repositories`.
- `buildFlowReport` keeps the `repo` argument as now.
- Update the fake `flowFacts` in `test/http.test.ts` and the callers in `store-pg.test.ts` if they exist.

### Run log

- After `store.getRun(runId)`: `const task = await store.getTask(run.taskId)`. If no task or not visible: `404` "Run not found.".

### Recheck

- `POST /api/repositories/recheck`: if `!can(user, 'admin', null, config)`: `403` "Only an admin can recheck the repositories.".

### Epic and story detail (`epic.ts`)

- `epicDetail(store, task, canView: (repo: string) => boolean)`: filter `store.listStories(task.id)` with `canView(t.repo)` before `byKey` and `fixStories`.
- `storyDetail(store, task, canView)`: return `null` when the epic task is missing or `!canView(epic.repo)`.

```mermaid
flowchart TD
  A[Request with session] --> B{Task exists?}
  B -- no --> N[404]
  B -- yes --> C{can view repo?}
  C -- no --> N
  C -- yes --> D{route needs approve?}
  D -- no --> H[handler]
  D -- yes --> E{can approve repo?}
  E -- no --> F[403]
  E -- yes --> H
```

## Tests

New file `apps/factory/test/route-access.test.ts`. Move the login helpers of `test/auth.test.ts` (the `oauth2-mock-server` set-up and `login()`) to `test/helpers/oidc.ts` and use them in both files. The mock server gives the roles in the ID token. Config: repositories `org/a` (viewers `a-view`, approvers `a-approve`) and `org/b` (viewers `b-view`), `admins: factory-admins`. The fake store has a task in `org/a`, a task in `org/b`, an epic in `org/a` with a story in `org/a` and a fix story in `org/b`, and one run for the task in `org/a`. Users: no session, a user with no role, viewer of `org/a`, approver of `org/a`, admin. POST and DELETE requests send `Origin: <publicUrl>`.

- T1 (R1, R2): `GET /api/tasks` and `GET /api/repositories`: no role → empty; viewer and approver of `org/a` → only `org/a`; admin → both. No session → `401`.
- T2 (R3, R4): `GET /api/reports/flow`: the fake `flowFacts` records its `repos` argument. Viewer of `org/a` → `['org/a']`; admin → `null`; `?repo=org/b` for the viewer of `org/a` → `400`.
- T3 (R5): each task route of the table, for the task of `org/b`, with the viewer of `org/a` → `404` with the same body as for a missing ID.
- T4 (R6): each approver route and the comment delete, for the task of `org/a`, with the viewer of `org/a` → `403`, and the fake Temporal handle gets no signal. With the approver → not `403` or `404`.
- T5 (R7): the viewer of `org/a` gets `200` on the task detail, the task state, a new comment, a comment resolve, and the answers (task in `spec_review`).
- T6 (R8): `GET /api/runs/:runId/events` for the run of `org/a`: user with no role → `404`; viewer → stream starts.
- T7 (R9): recheck: approver → `403`, `recheckRepositories` not called; admin → `200`, called once.
- T8 (R10, R11): the epic detail for the viewer of `org/a` has no fix story of `org/b`. The admin sees it. A story of an epic in `org/b` gives `story: null` to the viewer of `org/a`.
- T9 (R12): the current tests pass. The type check, lint, and tests pass.

## Out of scope

- The right of the comment author to delete the own comment, and the author of a comment and of the approval (story `audit-user`).
- The login page, the header, and the hidden buttons of the dashboard (story `dashboard-login`).
- Rights checks for the other repositories of a task (`withRepos`). The main repository of the task decides.
- A filter of `/api/stream`: it sends only `{ type: 'tasks' }`.
- The read-only badge port.
