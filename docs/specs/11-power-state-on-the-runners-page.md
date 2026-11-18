## Summary

**Problem**
- The operator cannot see on the Runners page if a cloud runner VM is stopped, starts, is ready, or stops. The factory only writes this to the log.
- The operator cannot see when the factory last started or stopped the VM, so it is hard to check the cost and the idle stop.

**Idea**
- The runner pool (the part of the factory that gives runs to runners) already tells each change of the VM state. The factory now also writes each change, with its time, to the runner row in the database, and tells the dashboard to reload.
- The Runners page shows a state badge and the two times for each runner that has a VM power section. Other runners show as before.

**What the agent will do**
1. Add a database migration in `apps/factory/migrations/` that adds the power state and the last start and stop times to the runners table.
2. Change the store in `apps/factory/src/db/store.ts`: the runner sync at the factory start takes the power state, a new write saves each state change and tells the dashboard, and the runner list returns the new fields.
3. Add the power fields to the runner data that the dashboard gets, in `packages/shared/src/api.ts`.
4. Connect the state changes of the pool to the new store write in `apps/factory/src/main.ts`, in the same sequence as the pool sends them.
5. Show the state badge and the times on the Runners page in `apps/dashboard/src/views/RunnersView.vue`.

**Result**
- Before: the Runners page shows only online or offline, the slots, and the runs. After: a runner with a VM also shows `stopped`, `starting`, `ready`, or `stopping`, and the time since the last start and the last stop.

**No change**
- The start and stop logic of the pool, the Azure provider, the configuration file, and the runners with no VM.

**Risks and assumptions**
- This changes one line of the decision "Runners on demand" in `docs/DECISIONS.md`: the power state is no longer "only logged". The pool in memory stays the source of the state; the database is a copy for the dashboard.
- The last start time is the time of the change to `starting`. The last stop time is the time of the change to `stopped` (after a stop, a failed start, or an eviction).
- The times stay after a factory restart. A runner that loses its VM section loses the state and the times.

## Goal

The Runners page shows the power state and the last start and stop times of each runner with `power`.

## Current behavior

- `RunnerPool` (`apps/factory/src/runner/pool.ts`) keeps a state for each powered runner: `stopped`, `starting`, `ready`, `stopping`. It calls `onPowerChange(name, state, at)` for each change.
- `main.ts` connects `onPowerChange` only to `log`.
- The table `runners` (migration `0001_initial.sql`) has `name`, `type`, `host`, `slots`, `busy`, `last_seen_at`. No power columns.
- `Store.syncRunners` writes the runners at the factory start. `Store.listRunners` returns `RunnerDto` with no power data.
- At the start, `main.ts` reads the VM state, calls `syncRunners`, makes the pool (all powered runners start in `stopped`), and calls `pool.initPower(name, 'ready')` for each name in `readyAtStart`.
- `RunnersView.vue` shows the online badge, the type, the host, the last seen time, the slots, and the active runs.

## Required behavior

- The database has a copy of the pool power state of each powered runner, with the time of the last change to `starting` and to `stopped`.
- Each pool state change updates the row and sends the change `runners`, so the open Runners page reloads.
- The Runners page shows the state and the two times for a powered runner. A runner with no `power` shows exactly as before.

## Requirements

- R1. A new migration `apps/factory/migrations/0016_runner_power.sql` adds to `runners`: `power_state text` (null allowed, a check that the value is null or one of `stopped`, `starting`, `ready`, `stopping`), `power_started_at timestamptz`, `power_stopped_at timestamptz`. Old files do not change.
- R2. `syncRunners` takes for each runner `power: PoolPowerState | null`. It writes `power_state` from it. When `power` is null, it sets `power_state`, `power_started_at`, and `power_stopped_at` to null. When `power` is not null, it keeps the existing `power_started_at` and `power_stopped_at`.
- R3. A new `Store.setRunnerPower(name, state, at)` sets `power_state = state`. For `starting` it also sets `power_started_at = at`. For `stopped` it also sets `power_stopped_at = at`. For `ready` and `stopping` the times do not change. It then calls `notify('runners')`. It does not change `last_seen_at` or `busy`.
- R4. `RunnerDto` in `packages/shared/src/api.ts` gets `power: { state: 'stopped' | 'starting' | 'ready' | 'stopping'; lastStartedAt: string | null; lastStoppedAt: string | null } | null`. `listRunners` returns `power: null` when `power_state` is null, else the object with ISO times.
- R5. `main.ts` passes `power` to `syncRunners`: null for a runner with no `power`, `ready` for a runner in `readyAtStart`, else `stopped`. This is the same state that the pool has after `initPower`.
- R6. `main.ts` connects `onPowerChange` to `store.setRunnerPower` and keeps the log line. The writes run one after the other in the sequence of the calls (one promise chain). A failed write is logged and does not stop the chain or the pool.
- R7. `RunnersView.vue` shows, for a runner with `power`, a badge with the state and the text "last start <ago> · last stop <ago>" (with "never" for a null time). Badge classes: `ready` → `ok`, `starting` and `stopping` → `warn`, `stopped` → `info`. A runner with `power: null` shows no badge and no times.
- R8. The mapping from a power state to the badge class is a pure function in `apps/dashboard/src/format.ts`.
- R9. `runnerRow()` in `apps/factory/test/helpers/typed-fakes.ts` sets `power: null` by default.
- R10. All tests, `pnpm typecheck`, and the dashboard build pass.

## Design

```mermaid
sequenceDiagram
  participant Pool as RunnerPool
  participant Main as main.ts
  participant Store
  participant DB as PostgreSQL
  participant UI as Runners page
  Pool->>Main: onPowerChange(name, state, at)
  Main->>Main: log, then add to the write chain
  Main->>Store: setRunnerPower(name, state, at)
  Store->>DB: update runners
  Store->>DB: pg_notify runners
  DB-->>UI: change "runners"
  UI->>Store: GET /api/runners (listRunners)
```

- Migration SQL:
  ```sql
  -- Up Migration
  alter table runners
    add column power_state text check (power_state in ('stopped', 'starting', 'ready', 'stopping')),
    add column power_started_at timestamptz,
    add column power_stopped_at timestamptz;
  ```
- `syncRunners` upsert: `power_state = excluded.power_state`, and
  `power_started_at = case when excluded.power_state is null then null else runners.power_started_at end` (the same for `power_stopped_at`). A new row gets null times.
- `setRunnerPower` uses one `update ... set power_state = $2, power_started_at = case when $2 = 'starting' then $3 else power_started_at end, power_stopped_at = case when $2 = 'stopped' then $3 else power_stopped_at end where name = $1`. Pass the state as text with an explicit cast (`$2::text`) so PostgreSQL knows the parameter type.
- Add `export type RunnerPowerState = 'stopped' | 'starting' | 'ready' | 'stopping'` to `packages/shared/src/api.ts` and use it in `RunnerDto`. In `pool.ts`, `PoolPowerState` becomes an alias of it, so the store, the pool, and the dashboard use one list of states.
- Sequence of the writes in `main.ts`: `pg.Pool` can run two queries on two connections, so `starting` then `ready` could commit in the wrong order. A chain `powerWrites = powerWrites.then(() => store.setRunnerPower(...)).catch(log)` keeps the order. The pool is created after `syncRunners`, so the row exists before the first change.
- Dashboard: reuse `ago()` from `format.ts`, the `useNow` timer, and the existing badge styles. Put the power badge next to the online badge in the card head, and the times in a new `sub` line.

## Tests

- `apps/factory/test/store-pg.test.ts` (real PostgreSQL, skips with `NO_POSTGRES` as the other tests):
  - `syncRunners` with one powered runner (`stopped`) and one with `power: null`: `listRunners` gives `power: { state: 'stopped', lastStartedAt: null, lastStoppedAt: null }` and `power: null`.
  - `setRunnerPower` with `starting` at time T1 sets `lastStartedAt` = T1; `ready` keeps it; `stopping` changes only the state; `stopped` at T2 sets `lastStoppedAt` = T2.
  - A second `syncRunners` with `power: 'stopped'` keeps both times. A `syncRunners` with `power: null` clears the state and the times.
  - The migration check rejects a bad state (a direct `update` with `'broken'` fails).
- `apps/factory/test/store.test.ts`: add `setRunnerPower` to the table "Store notifications" with the change `runners`.
- `apps/dashboard/test/format.test.ts`: the badge class for each of the four states.
- `apps/factory/test/http.test.ts`: the `/api/runners` test still passes with `power: null` from `runnerRow()`, and one case with a `power` object returns it unchanged.

## Out of scope

- A change to the pool logic, the provider, `factory.yaml`, or the Terraform files.
- Buttons on the dashboard to start or stop a VM.
- A history of the power changes. Only the last start and the last stop are kept.
- The provider state of the VM (for example a VM that Azure started outside the factory). The page shows the pool state.
- Updates to `docs/DECISIONS.md` other than the one changed line in "Runners on demand": the code step changes "The power state stays in memory and is only logged" to tell that the factory writes a copy to the table `runners` for the dashboard.
