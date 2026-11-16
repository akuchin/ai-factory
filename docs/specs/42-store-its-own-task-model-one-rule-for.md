# Store: its own task model, one rule for notify

## Summary

**Problem**
- The workflow code uses the same task object that the web API sends to the browser. A change for the dashboard can break the workflow logic.
- Some database changes do not tell the dashboard about the change. For example, the runner of a new run is not shown until a different event occurs.

**Idea**
- The database layer returns its own task object with real dates. Only the web layer converts it to the browser format, so the workflow code never sees the browser format.
- The database layer becomes the one place that tells the dashboard about changes: each method that writes data also sends the change message. Then no caller can forget it.

**What the agent will do**
1. Add a task type with real dates in `apps/factory/src/db/store.ts`, and convert it to the browser format in `apps/factory/src/http/server.ts`.
2. Move the check "is the repository token set" from the database layer to the web handler in `server.ts`.
3. Send the change message in each database method that writes data, and remove the poller's own messages in `apps/factory/src/poller.ts`.
4. Move two spec types out of the browser-format file in `packages/shared/src/` into a new file, so the workflow code uses no browser-format type.
5. Make the date helper and the run role strictly typed, and record the change-message rule in `docs/DECISIONS.md`.

**Result**
- Runner of a new run on the dashboard: shown after the next event → shown at once.
- Dashboard after a PR merge, a status label change, or a new runner heartbeat: late or no update → update at once.
- A change of the browser format: can break the workflow → only changes the web layer.

**No change**
- The JSON that the API sends, the dashboard code, the database tables, and the workflow steps.

**Risks and assumptions**
- The dashboard gets more change messages, for example one each 10 seconds from the runner heartbeat. Each message only makes the dashboard read a list again.
- Other store results (runs, comments, problems) still use the browser format. A later issue can change them.

## Goal

- The workflow code (`apps/factory/src/temporal/`) depends on store types, not on API types.
- The dashboard gets a change message after each data change.
- The store has no presentation logic.

## Current behavior

- `Store.getTask` and `Store.listTasks` (`apps/factory/src/db/store.ts`) return `TaskDto` from `packages/shared/src/api.ts`. The dates are ISO strings. `temporal/deps.ts` defines `type Task = NonNullable<Awaited<ReturnType<Store['getTask']>>>`, so the activities use `TaskDto`. `http/server.ts` defines the same type as `TaskRow`.
- `Store.listRepositories(env)` reads the process environment to calculate `tokenPresent`. `server.ts` calls it with `process.env`.
- These store methods change data and do not call `notify`: `syncRepositories`, `setRepoPoll`, `ensureTask`, `setLabeledAt`, `markWorkflowStarted`, `syncLabelPresence`, `markInterrupted`, `setRunRunner`, `saveCheckpoint`, `markCommentsSent`, `applyReplies`, `setSpecChanges`, `setPrEnd`, `setStatusLabel`, `touchRunners`. The poller calls `store.notify` itself 3 times (`poller.ts`: after all repositories, after the issues of a repository, after the PRs of a repository).
- `iso(d: Date | null): string | null` is the only signature. The code uses `iso(...)!` for columns that are `not null`.
- `RunDto.role`, `NewRun.role`, and `RunRow.role` are `string`. `r.role === 'code'` in `temporal/pull-request.ts` is not type checked.
- `temporal/step-result.ts` imports `MermaidError`, and `temporal/task.ts` and `temporal/workflows.ts` import `SpecProblemAction`. Both types are in `packages/shared/src/api.ts`.

## Required behavior

- The store returns a `Task` with `Date` values. The HTTP layer maps `Task` to `TaskDto`. The JSON of the API does not change.
- The HTTP handler calculates `tokenPresent`.
- Rule: each `Store` method that changes data calls `notify` after the change (after the commit, if it uses a transaction). A method can skip `notify` only when it changed no row. No code outside the store calls `notify`.
- `iso` has the overloads `iso(d: Date): string` and `iso(d: Date | null): string | null`. No `iso(...)!` remains.
- `role` is `StepRole` in `RunDto`, `NewRun`, and the run row type.
- No file in `apps/factory/src/temporal/` imports a type that `packages/shared/src/api.ts` declares.

## Requirements

- R1: `store.ts` exports `interface Task`. It has all fields of `TaskDto`. The fields `createdAt`, `updatedAt`, `finishedAt`, `activeRunStartedAt`, `labeledAt`, `prMergedAt`, `prClosedAt` are `Date` (or `Date | null` where `TaskDto` has `string | null`). `getTask` returns `Promise<Task | null>`. `listTasks` returns `Promise<Task[]>`.
- R2: `temporal/deps.ts` uses the store `Task` type. `Task['createdAt']` in `temporal/` is `Date`, not `string`.
- R3: A function `toTaskDto(t: Task): TaskDto` in the HTTP layer converts the dates with `toISOString()`. `GET /api/tasks`, `GET /api/tasks/:id`, and `GET /api/tasks/:id/state` send the same JSON as before.
- R4: `Store.listRepositories()` has no parameter. It returns rows with `tokenEnv` and no `tokenPresent`. The handler of `GET /api/repositories` adds `tokenPresent: Boolean(process.env[tokenEnv])`. The JSON does not change.
- R5: Each method in the list of "Current behavior" calls `notify` with the correct message type: `repositories` for `syncRepositories` and `setRepoPoll`, `runners` for `touchRunners`, `tasks` for the others.
- R6: `syncLabelPresence`, `markInterrupted`, and `ensureTask` do not call `notify` when they changed no row. `ensureTask` calls `notify` when it inserts a task or when the title changes, and not when it only finds the same title.
- R7: `poller.ts` does not call `store.notify`. No file outside `db/store.ts` calls `store.notify` (the HTTP stream sends its own messages to the browser and stays).
- R8: `iso` has the two overloads of "Required behavior". `grep -n "iso(.*)!" apps/factory/src` finds nothing.
- R9: `RunDto.role`, `NewRun.role`, and the run row type use `StepRole` from `packages/shared/src/pipeline.ts`.
- R10: `MermaidError` and `SpecProblemAction` move to a new file `packages/shared/src/spec.ts`. `index.ts` exports it. `api.ts` imports the two types from it. No file in `apps/factory/src/temporal/` imports a name that `api.ts` exports.
- R11: `docs/DECISIONS.md` has a new section "Store notifications" with the rule of R5 to R7 and the reason. `docs/DECISIONS.md` section "Store changes of many rows" stays true.
- R12: `pnpm` type check, lint, and all tests pass.

## Design

### Task type and mapping

- In `store.ts`, `interface Task` lists the fields. `toTask(r: TaskRow): Task` copies the `Date` values of the row with no conversion. The `Task` type does not import `TaskDto`.
- `FactTask` stays. It is a smaller row for the reports.
- Add `apps/factory/src/http/dto.ts` with `toTaskDto(t: Task): TaskDto`. It uses `iso`.
- `server.ts`: remove the local `TaskRow` type and use `Task`. `GET /api/tasks` returns `(await store.listTasks()).map(toTaskDto)`. The detail builds `{ ...toTaskDto(task), withRepos, ... }`. `TaskStateDto.updatedAt` is `iso(task.updatedAt)`.
- `temporal/deps.ts`: `export type { Task } from '../db/store'` (or an import). The activities read no date field of the task now, so no logic changes.
- Move `iso` to `apps/factory/src/util.ts`, so that the store and the HTTP layer use one function:

```ts
export function iso(d: Date): string;
export function iso(d: Date | null): string | null;
export function iso(d: Date | null): string | null {
  return d ? d.toISOString() : null;
}
```

- The row types in `store.ts` must declare the `not null` columns as `Date` (not `Date | null`), so the overload `iso(d: Date): string` applies. Correct each row type where this is not so.

### Repositories

- `listRepositories()` returns `Omit<RepositoryDto, 'tokenPresent'>[]`. The handler maps each row: `{ ...r, tokenPresent: Boolean(process.env[r.tokenEnv]) }`.

### Notify rule

- The store owns the rule because most setters already call `notify`, and a rule in the callers spreads the calls over the poller and many activities. A caller then can forget it, as now with `setRunRunner`.
- Methods with a row count (`syncLabelPresence`, `markInterrupted`, and the `update` in `setPrEnd`, `setStatusLabel`, `setLabeledAt`) use `rowCount > 0` to decide.
- `ensureTask`: the `update` returns also if the title changed. Example: select the old title in a `from` sub-select and return `old.title is distinct from $3 as title_changed`. The insert path always notifies.
- `markCommentsSent` with an empty list sends no query and no `notify`.
- `poller.ts`: remove the three `notify` calls and the `changed` variables that only serve them. `syncLabelPresence` can then return `void`; keep `boolean` only if a caller still needs it.
- `touchRunners` runs each 10 s in `main.ts`. A `runners` message each 10 s is accepted: the dashboard then also sees when a runner goes offline.
- A failure of `notify` makes the method throw, as the other setters do now. The poller already catches the errors of each repository and each PR.

```mermaid
sequenceDiagram
  participant C as Caller (poller or activity)
  participant S as Store
  participant P as PostgreSQL
  participant H as HTTP server
  participant D as Dashboard
  C->>S: setRunRunner(run, runner)
  S->>P: update runs
  S->>P: pg_notify(factory_changes, tasks)
  P-->>H: notification
  H-->>D: SSE message tasks
  D->>H: GET /api/tasks
```

### Role type

- `api.ts` already imports from `./pipeline`. Add `StepRole` to that import and use it for `RunDto.role`. `NewRun.role` and `RunRow.role` in `store.ts` use `StepRole`. The database column stays `text`; the factory writes only values of `StepRole`.

### Spec types

- New file `packages/shared/src/spec.ts` with `MermaidError` and `SpecProblemAction`, with their comments. Remove them from `api.ts`. `api.ts` uses `import type { MermaidError, SpecProblemAction } from './spec'` and does not export them again, so `index.ts` exports each name one time.

### Documents

- `docs/DECISIONS.md`: add "Store notifications" near "Store changes of many rows": the rule, the reason, and the 10 s message of `touchRunners`. Also write that the store returns its own types for the workflow code, and the HTTP layer maps them to the DTOs.
- `docs/ARCHITECTURE.md`: correct each sentence that says the poller sends the notification, if one exists.

## Tests

- T1 (R1, R2): a type test (`expectTypeOf`) in `apps/factory/test/` checks that `Task['createdAt']` from `temporal/deps.ts` is `Date` and that `Awaited<ReturnType<Store['getTask']>>` is `Task | null`.
- T2 (R1): `store-pg.test.ts`: `getTask` returns `createdAt` and `updatedAt` as `Date`. The existing `stepState` tests stay.
- T3 (R3): `http.test.ts`: the fake `getTask` and `listTasks` return a `Task` with `Date` values. `GET /api/tasks`, `GET /api/tasks/:id`, and `GET /api/tasks/:id/state` return ISO strings, for example `"2026-11-16T10:00:00.000Z"`, and `null` for empty dates.
- T4 (R4): `http.test.ts`: with `process.env.X = 'v'` and a row with `tokenEnv: 'X'`, `GET /api/repositories` returns `tokenPresent: true`. With no `X`, it returns `false`. Restore the environment after the test.
- T5 (R5): `store.test.ts` (fake `pg.Pool`): for each method of the list, the SQL texts contain `select pg_notify($1, $2)` after the change, with the correct message type. For `syncRepositories`, the notify is after `commit`.
- T6 (R6): `store.test.ts`: `syncLabelPresence` and `markInterrupted` with `rowCount: 0` send no `pg_notify`. `store-pg.test.ts`: `ensureTask` two times with the same title notifies one time; a third call with a new title notifies again. Count the notifications with a `LISTEN` client or a spy on `notify`.
- T7 (R7): `poller.test.ts`: update T3 so that `store.notify` is not called by the poller. Update T2 so that the failure comes from `setRepoPoll` or `listLabeledIssues`, not from `notify`. A source test checks that no file in `apps/factory/src/` except `db/store.ts` contains `store.notify(`.
- T8 (R8): the type check passes with no `iso(...)!`. A source test checks that `apps/factory/src/` has no match of `/iso\([^)]*\)!/`.
- T9 (R9): the type check passes. A `@ts-expect-error` line in the type test assigns `'other'` to `RunDto['role']`.
- T10 (R10): a source test reads the export names of `packages/shared/src/api.ts` (regex `export (interface|type|const|function) (\w+)`), reads the named imports from `@ai-factory/shared` in each file of `apps/factory/src/temporal/`, and checks that the two sets have no common name.
- T11 (R12): `pnpm` check script of the repository passes.

## Out of scope

- Store types with `Date` values for runs, comments, problems, spec versions, task repositories, and runners. `listRuns` and the other methods still return DTOs. The activities do not import these types, so the acceptance check holds. A later issue can change them.
- A change of the JSON of the API or of the dashboard.
- A batch of many notifications into one message.
- A change of the database schema.
