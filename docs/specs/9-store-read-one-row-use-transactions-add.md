## Summary

**Problem**
- The factory database code reads all spec versions or all problem reports of a task to get one of them.
- Some changes of many rows (comment replies, the list of repositories, the list of runners) can stop half done if an error occurs. The row conversion code has no types, and one code comment tells the wrong thing.

**Idea**
- Each read of one row asks the database for only that row.
- Each change of many rows becomes one database statement or one transaction (a group of statements that the database applies fully or not at all). If an error occurs, the database keeps the old data.
- The database rows get TypeScript types, so the compiler checks the conversion code. The behavior that the dashboard and the workflow see stays the same.

**What the agent will do**
1. Change the reads of one spec version and of the last problem report in `apps/factory/src/db/store.ts`, so that they read one row.
2. Change the save of comment replies in the same file to one statement, so that all replies are saved together or none.
3. Put the sync of repositories and of runners at the start of the factory in a transaction, with a shared helper that the run finish also uses.
4. Add row types in the same file, remove the untyped parameters and the lint comments, and correct the comment of the task creation.
5. Add a unit test file for these Store methods with a fake database connection, and record the decision and the rejected option in `docs/DECISIONS.md` and `docs/ALTERNATIVES.md`.

**Result**
- One spec version or problem report: all rows are read → one row is read.
- An error during a sync or a reply save: part of the rows change → no row changes.

**No change**
- The database schema, the migrations, the public methods of the Store and their results, the dashboard, the API, the workflow, and the gate test files in `.ai-factory/`.

**Risks and assumptions**
- The project has no test with a real PostgreSQL. The new tests check the SQL calls with a fake connection, not the SQL result in a database.
- The start of the factory is the only caller of the two sync methods, so the short lock of the transaction has no effect on other work.

## Goal

Make `apps/factory/src/db/store.ts` read only the rows it needs, make each change of more than one row atomic, and give the row mappers types. The behavior does not change. All tests and the type check pass.

## Current behavior

File: `apps/factory/src/db/store.ts`.

- `getSpecVersion(taskId, version)` calls `listSpecVersions(taskId)`. It reads all spec versions with their full content and then finds one in memory.
- `latestProblem(taskId)` calls `listProblems(taskId)` and takes the last item.
- `applyReplies(runId, version, replies)` reads the IDs of the open comments of the run. Then it sends one `update` for each comment. It uses the pool, so each statement can use a different connection, and there is no transaction. An error in the middle leaves some comments "answered" and some "open".
- `syncRepositories(repos)` and `syncRunners(runners)` send one `insert ... on conflict` for each item and then one `delete`. There is no transaction. `syncRunners` then calls `notify('runners')`.
- `finishRun` already uses a transaction: `pool.connect()`, `begin`, `commit`, `rollback` on error, `release()` in `finally`.
- `toTask`, `toComment`, `toProblem`, `toRun` take `r: any`. Each has a `// eslint-disable-next-line @typescript-eslint/no-explicit-any` comment. The project has no ESLint. Other mappers in methods (`listRepositories`, `listSpecVersions`, `listRunners`, `flowFacts`, `listTaskRepos`, `listFollowedPrs`) use the untyped rows of `pool.query` (`any`).
- `ensureTask` has the comment "Read first. An insert with "on conflict" uses a sequence value on each poll." The code sends an `update ... returning` first, not a read.

Callers: `getSpecVersion` in `apps/factory/src/http/server.ts`; `latestProblem` and `applyReplies` in `apps/factory/src/temporal/activities.ts`; the sync methods in `apps/factory/src/main.ts`. The fakes in `apps/factory/test/http.test.ts` and `.ai-factory/gates/harness.ts` use the method names and the signatures.

## Required behavior

- The public methods of `Store` keep their names, parameters, and return types and values.
- One-row reads ask the database for one row.
- Each change of many rows is one statement or one transaction.
- The file has no `any` in the row mappers and no `eslint-disable` comment.

## Requirements

- R1. `getSpecVersion(taskId, version)` sends one query: `select ... from spec_versions where task_id = $1 and version = $2`. It returns the same `SpecVersionDto` as the item of `listSpecVersions`, or `null` if there is no row. It does not call `listSpecVersions`. (`spec_versions` has no `id` column; `(task_id, version)` is the primary key, so the query gives 0 or 1 rows.)
- R2. `getSpecVersion` and `listSpecVersions` use one shared mapper `toSpecVersion`.
- R3. `latestProblem(taskId)` sends one query: `select * from spec_problems where task_id = $1 order by id desc limit 1`. It returns the same `SpecProblemDto` as the last item of `listProblems`, or `null`. It does not call `listProblems`.
- R4. `applyReplies(runId, version, replies)` sends exactly one SQL statement. The statement sets `state = 'answered'`, `reply`, `reply_version = version`, and `updated_at = now()` on each comment with `sent_run_id = runId` and `state = 'open'`. The reply is the value of `replies` for the comment ID, or the text `The agent gave no reply to this comment.` if `replies` has no value. Comments of other runs and comments that are not open do not change.
- R5. The IDs and the replies go to the statement as two array parameters (`bigint[]` and `text[]`) in the same sequence. An empty `replies` map is valid: then all open comments of the run get the default text.
- R6. `syncRepositories` runs all its `insert ... on conflict` statements and the `delete` in one transaction on one client. On an error, it sends `rollback`, releases the client, and throws the same error.
- R7. `syncRunners` does the same as R6 for its statements. It calls `notify('runners')` only after `commit`.
- R8. A private helper `Store.transaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T>` does `connect`, `begin`, `commit`, `rollback` on error, and `release` in `finally`. `syncRepositories`, `syncRunners`, and `finishRun` use it. `finishRun` keeps its statements and calls `notify('tasks')` after the transaction, as now.
- R9. The file defines row interfaces for the table rows that it maps, at least `TaskRow` (the `TASK_SELECT` row with `active_run_id`, `active_run_started_at`, `with_prs`), `RunRow`, `SpecCommentRow`, `SpecProblemRow`, `SpecVersionRow`, `RepositoryRow`, and `RunnerRow` (with `online` and `active`). The fields have the types that `pg` returns: `Date` for `timestamptz`, `number` for `integer`, `bigint` (by the parser in the file), and `double precision`, `string` for `text` and `uuid`, `T | null` for nullable columns.
- R10. Each `pool.query` and `client.query` whose rows the code reads uses a type parameter (`query<RunRow>(...)`). `toTask`, `toComment`, `toProblem`, `toRun`, and `toSpecVersion` take a row interface, not `any`.
- R11. `apps/factory/src/db/store.ts` contains no `any` type and no `eslint-disable` comment. `grep -nE ': any\b|eslint-disable' apps/factory/src/db/store.ts` gives no output.
- R12. The comment in `ensureTask` tells the real sequence: the method updates the title first; it sends the `insert` only if no row exists, because an `insert ... on conflict` uses a sequence value on each poll.
- R13. The public signatures of `Store` do not change. `.ai-factory/` and the migrations do not change.
- R14. `pnpm -r typecheck` and `pnpm -r test` pass, with the new tests of the "Tests" section.
- R15. `docs/DECISIONS.md` gets a short rule: a Store method that changes more than one row uses one statement or one transaction. `docs/ALTERNATIVES.md` gets the rejected option of the "Design" section.

## Design

### One-row reads

```ts
async getSpecVersion(taskId: number, version: number): Promise<SpecVersionDto | null> {
  const { rows } = await this.pool.query<SpecVersionRow>(
    'select * from spec_versions where task_id = $1 and version = $2',
    [taskId, version],
  );
  return rows[0] ? toSpecVersion(rows[0]) : null;
}
```

`latestProblem` is the same with `order by id desc limit 1` and `toProblem`.

### applyReplies in one statement

```sql
update spec_comments c
set state = 'answered',
    reply = coalesce(
      (select r.reply from unnest($2::bigint[], $3::text[]) as r(id, reply) where r.id = c.id),
      $4),
    reply_version = $5,
    updated_at = now()
where c.sent_run_id = $1 and c.state = 'open'
```

Parameters: `[runId, [...replies.keys()], [...replies.values()], 'The agent gave no reply to this comment.', version]`. One statement is atomic in PostgreSQL. The read of the IDs is not necessary any more.

### Transactions for the syncs

The sync methods keep the loop of `insert ... on conflict` statements, but on the client of `this.transaction(...)`. The loop stays because the config can in theory contain the same name two times; one `insert ... select from unnest(...) on conflict do update` then fails with "cannot affect row a second time". The loop keeps the current result (the last item wins).

```mermaid
sequenceDiagram
    participant S as Store
    participant P as PostgreSQL
    S->>P: begin
    loop each repository or runner
        S->>P: insert ... on conflict do update
    end
    S->>P: delete the rows that are not in the list
    alt no error
        S->>P: commit
    else error
        S->>P: rollback
    end
    S->>S: release the client
```

### Row types

Put the row interfaces next to the mappers at the end of the file (interfaces are hoisted for types). Use the shared types for typed columns, for example `state: TaskState`, `findings: Finding[]`, `checks: RepoCheck[]`, `mermaid_errors: MermaidError[]`, `pipeline: Pipeline | null`. Small one-off rows (for example `{ log_path: string }`, `{ version: number }`) can use an inline type parameter.

## Tests

New file `apps/factory/test/store.test.ts` (vitest). A fake `pg.Pool` records each `query(text, values)` call and gives prepared rows. `connect()` gives a fake client that records its calls on the same list and has `release()`. The test makes `new Store(fake as unknown as pg.Pool)`.

- T1 (R1, R2): `getSpecVersion(1, 2)` sends one query with `where task_id = $1 and version = $2` and values `[1, 2]`. With one prepared row, it returns the mapped `SpecVersionDto` (ISO `createdAt`). With no rows, it returns `null`.
- T2 (R3): `latestProblem(1)` sends one query that contains `order by id desc limit 1`, and maps the row; with no rows it returns `null`.
- T3 (R4, R5): `applyReplies('run', 3, new Map([[5, 'ok'], [7, 'no']]))` sends exactly one query. The values are `['run', [5, 7], ['ok', 'no'], 'The agent gave no reply to this comment.', 3]`.
- T4 (R6, R8): `syncRepositories([a, b])` sends, in sequence: `begin`, two inserts, one delete, `commit`, all on the client, and calls `release()` one time.
- T5 (R6): if the second insert throws, the method rejects with the same error, sends `rollback`, sends no `commit`, and calls `release()`.
- T6 (R7): `syncRunners` sends `commit` before `pg_notify`. On an error, it sends no `pg_notify`.
- T7 (R8): `finishRun` still sends `begin`, the run update, the task update, `commit`, then `pg_notify`.
- R11 is checked by the `grep` command. R9, R10 are checked by `pnpm -r typecheck`. The existing tests (`http.test.ts`, the gate harness) check R13.

## Out of scope

- A test with a real PostgreSQL (PGlite or a container). `docs/ALTERNATIVES.md` ("Dogfooding") does not select PGlite now.
- A query builder or an ORM. `docs/ALTERNATIVES.md` rejects Kysely and Drizzle; the factory uses `pg` with plain SQL.
- Adding ESLint to the project.
- Other performance changes, for example the three extra queries of `flowFacts`.
- Changes to the schema, the indexes, or the migrations.
