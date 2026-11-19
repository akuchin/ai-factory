## Summary

**Problem**
- Two database functions of the factory take a connection from the shared connection pool and give it back with the same copied code. Each copy has its own comment for one rule: after an error, close the connection, do not give it back.
- A new place that takes a connection can forget this rule. Then the pool can give a broken connection to the next query.

**Idea**
- One small function takes a connection, runs the given work, and gives the connection back. If the work fails, it closes the connection and throws the same error again.
- Both current places use this function, so the rule and its reason are in one place only.

**What the agent will do**
1. Add the new function in a new file `apps/factory/src/db/client.ts`, with the one comment that tells why a failed connection is closed.
2. Change the transaction helper of the database store in `apps/factory/src/db/store.ts` to use the new function, so that it keeps only begin, commit, and rollback.
3. Change the database migration start in `apps/factory/src/db/migrations.ts` to use the new function.
4. Add tests for the new function with a fake pool in `apps/factory/test/db-client.test.ts`.
5. Update the decision about the transaction helper in `docs/DECISIONS.md`.

**Result**
- Before: two copies of the connection code and two different comments → after: one function, one comment. The operator sees no change in the behavior of the factory.

**No change**
- The SQL, the migrations, the pool size, and the public methods of the store.

**Risks and assumptions**
- Assumption: a closed connection after an error is still correct, also after a successful rollback. This is the current behavior.

## Goal

Put the rule "after an error, destroy the pool client" in one function, `withClient()`. Then a new user of `pool.connect()` cannot forget the rule.

## Current behavior

- `Store.transaction()` (`apps/factory/src/db/store.ts`, about line 202) calls `this.pool.connect()`, declares `let failure: Error | undefined`, runs `begin`, `fn(client)`, `commit`. In `catch` it sets `failure = err instanceof Error ? err : new Error(String(err))`, runs `rollback` with `.catch(() => undefined)`, and throws `err` again. In `finally` it calls `client.release(failure)`, with the comment "A truthy value destroys the client: it may be broken."
- `migrate()` (`apps/factory/src/db/migrations.ts`) calls `pool.connect()` and runs `runner()` of `node-pg-migrate` with the client. It has the same `failure` code and the comment "After an error the connection can stay in an aborted transaction. Close it, do not give it back to the pool."
- These are the only calls of `pool.connect()` and `client.release(` in `apps/factory/src`.
- `pg`: `client.release(err)` with a truthy `err` destroys the client. `client.release()` with no argument gives it back to the pool.

## Required behavior

- `withClient(pool, fn)` gets a client from `pool`, calls `fn(client)`, and returns the result of `fn`.
- If `fn` resolves, the function calls `client.release()` with no argument.
- If `fn` throws, the function calls `client.release(error)` with an `Error`, and throws the original value again. If the original value is not an `Error`, `release()` gets `new Error(String(value))`, and the thrown value is still the original value.
- If `pool.connect()` throws, the error goes to the caller and `fn` is not called.
- `Store.transaction()` and `migrate()` keep their current behavior.

## Requirements

- R1. A new file `apps/factory/src/db/client.ts` exports `withClient<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T>`.
- R2. When `fn` resolves with a value, `withClient()` returns this value, and `release()` is called one time with no argument (or `undefined`).
- R3. When `fn` throws an `Error`, `withClient()` rejects with the same object, and `release()` is called one time with this `Error`.
- R4. When `fn` throws a value that is not an `Error` (for example the string `'boom'`), `withClient()` rejects with the same value, and `release()` is called one time with an `Error` whose message is `String(value)`.
- R5. When `pool.connect()` rejects, `withClient()` rejects with the same error and does not call `fn`.
- R6. `client.ts` has one comment that tells why a failed client is destroyed: the connection can be broken or stay in an aborted transaction. The two old comments in `store.ts` and `migrations.ts` are removed.
- R7. `Store.transaction()` uses `withClient()`. Inside it runs `begin`, `fn(client)`, `commit`; on an error it runs `rollback` with `.catch(() => undefined)` and throws the error again. It has no `failure` variable and no `release()` call.
- R8. `migrate()` uses `withClient()` around `runner()`, with the same options as now. It keeps the comment about the advisory lock of `node-pg-migrate`. It has no `failure` variable and no `release()` call.
- R9. `grep -rnE "pool\.connect\(\)|\.release\(" apps/factory/src` finds lines only in `apps/factory/src/db/client.ts` and the not related `lease?.release()` in `apps/factory/src/temporal/agent-step.ts`.
- R10. The existing tests `apps/factory/test/store.test.ts` and `apps/factory/test/store-pg.test.ts` pass with no change.
- R11. `docs/DECISIONS.md` (the item about `Store.transaction`, near line 1422) tells that `Store.transaction` does `begin`, `commit`, and `rollback`, and that `withClient()` in `db/client.ts` gets and releases the client for all users of `pool.connect()`.
- R12. `pnpm typecheck`, `pnpm lint`, and `pnpm test` pass.

## Design

```mermaid
flowchart TD
  A[withClient pool fn] --> B[pool.connect]
  B --> C[fn client]
  C -->|resolves| D[client.release no argument]
  D --> E[return result]
  C -->|throws value| F[client.release Error of value]
  F --> G[throw original value]
  T[Store.transaction] --> A
  M[migrate] --> A
```

Sketch of `client.ts`:

```ts
import type pg from 'pg';

export async function withClient<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    const result = await fn(client);
    client.release();
    return result;
  } catch (err) {
    // <one comment: the connection can be broken or stay in an aborted transaction; a truthy value makes pg destroy it>
    client.release(err instanceof Error ? err : new Error(String(err)));
    throw err;
  }
}
```

- `Store.transaction()` becomes `return withClient(this.pool, async (client) => { begin; try { result = await fn(client); commit; return result } catch (err) { rollback.catch(() => undefined); throw err } })`. The rollback runs before the release, as now.
- An error from `commit` goes to the `catch` of the inner function: rollback runs, then `withClient()` destroys the client. This is the current behavior.
- `migrate()` becomes `await withClient(pool, (client) => runner({ dbClient: client, ... }))`.
- The import in `store.ts` of `pg` stays: `Store.connect()` uses `pg.Pool`.

## Tests

New file `apps/factory/test/db-client.test.ts` (vitest). The fake pool is an object with `connect: async () => client`, cast to `pg.Pool`; the fake client records the arguments of `release()` (or use `vi.fn()`).

- T1 (R2): `fn` resolves with `42`. The result is `42`. `release` was called one time, with no argument or `undefined`.
- T2 (R3): `fn` throws `new Error('x')`. The promise rejects with the same object (`toBe`). `release` was called one time with this object.
- T3 (R4): `fn` throws `'boom'`. The promise rejects with `'boom'`. `release` got an `Error` with the message `'boom'`.
- T4 (R5): `connect` rejects. The promise rejects with that error; `fn` was not called.
- T5 (R7, R10): the existing `store.test.ts` tests for `finishRun`, `syncRepositories`, and `syncRunners` (commit and rollback cases) pass with no change.
- T6 (R9): the grep of R9 gives only the expected lines (manual check in the review).

## Out of scope

- Other uses of the pool (`pool.query()`), which release the client inside `pg`.
- A change of the pool size, of the transaction isolation, or of the migration options.
- A retry after a destroyed client.
