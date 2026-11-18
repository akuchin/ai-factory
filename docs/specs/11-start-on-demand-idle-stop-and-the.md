## Summary

**Problem**
- The factory never starts a runner cloud VM (virtual machine) for a run and never stops it, and at the factory start it waits for an SSH timeout on a stopped VM.

**Idea**
- The runner pool (the part that gives runs to runners) keeps a power state for each VM. When a run finds no free slot, the pool starts one stopped VM for all waiting runs, waits until Docker on it answers, and gives the slot; after the idle time with no runs, it deallocates the VM. At the start, the factory reads the VM state before it connects.

**What the agent will do**
1. Add the power states, the start on demand with a 5-minute limit, the idle stop, and an eviction check to `apps/factory/src/runner/pool.ts`, so that runs start the VM and an idle VM stops.
2. Use the eviction check in `apps/factory/src/temporal/agent-step.ts`, so that a run on an evicted cheap (Spot) VM tells this in its error.
3. Make the VM providers in `apps/factory/src/main.ts` and skip the Docker check and the old-workspace cleanup for a VM that does not run.
4. Add pool tests with a fake VM provider and fake timers in `apps/factory/test/pool.test.ts`.

**Result**
- A run on a stopped VM: waits forever → starts the VM and runs; an idle VM: runs all day → is deallocated after the idle time; a start with a stopped VM: SSH timeout → a log line.

**No change**
- Runners with no power settings, the configuration format, the Azure provider, the dashboard, the database, `compose.yaml`, `README.md`, Terraform.

**Risks and assumptions**
- The power state stays in memory and is only logged; the Runners page shows it in a later story.
- A failed or slow start fails all runs that wait for this VM, and the pool asks the cloud to deallocate it, so a broken VM does not cost money; "Retry" tries again.
- The pool starts a second VM only when the waiting runs are more than the free slots of the VMs that are ready or start now.

## Goal

The pool starts a powered runner when a run needs it, and deallocates it after `idleMinutes` with no run. The factory start does not contact a VM that does not run.

## Current behavior

- `RunnerPool` (`apps/factory/src/runner/pool.ts`) knows only slot counts. `acquire` loops each second until a runner that the run accepts has a free slot.
- `config.ts` already parses `power` (`provider: azure-vm`, `resourceGroup`, `vm`, `idleMinutes`, default 15). `createPowerProvider` in `runner/power.ts` makes a `PowerProvider` with `state()`, `start()`, `stop()`. `start()` and `stop()` return when the cloud accepts the request. No code uses them.
- `main.ts` calls `health()` and `listOrphans()` on each runner at the start. For a deallocated VM, each SSH call waits until a timeout.
- `withRunnerSlot` in `temporal/agent-step.ts` acquires a lease, runs the workspace, and releases the lease. A run error on a VM that Azure evicted has only the Docker or SSH message.

## Required behavior

- A runner with no `power` is always `ready`. Its behavior does not change.
- A runner with `power` has the pool state `stopped`, `starting`, `ready`, or `stopping`. Only a `ready` runner gives slots.
- `acquire` gives a free slot of a `ready` runner first. If there is none, the run waits, and the pool starts a `stopped` runner that the run accepts when the waiting runs are more than the free slots of the accepted runners that are `ready` or `starting`.
- The bring-up of a VM reads the provider state and acts on it: `stopping` → wait until `stopped`; `stopped` → `start()`; `starting` → wait; `running` → check `health()` until it is ok. Then the state is `ready`.
- The bring-up has a limit of 5 minutes. At an error or at the limit, all `acquire` calls that wait only for this runner fail with a clear message, the state becomes `stopped`, and the pool calls `stop()` (an error of this call is only logged).
- When a `ready` powered runner has no busy slot and no waiting `acquire` that accepts it, an idle timer of `idleMinutes` starts. A new lease or a waiting `acquire` cancels it. When it fires, the state becomes `stopping`, the pool calls `stop()` and waits until the provider tells `stopped`; then the state is `stopped`. If `stop()` fails, the state goes back to `ready` and the timer starts again.
- An `acquire` during `stopping` waits for the stop, then starts the VM again.
- When a run on a powered runner fails, the pool reads the provider state. If it is not `running`, the run error starts with "The runner VM <vm> of <runner> was evicted or stopped (state: <state>)." and the pool state becomes `stopped`.
- At the factory start, for each powered runner, `main.ts` reads the provider state before `health()` and `listOrphans()`. If the VM is not `running`, it skips both and logs the state. A `running` VM with an ok `health()` is `ready` and gets the idle timer.

```mermaid
stateDiagram-v2
  [*] --> stopped
  stopped --> starting: acquire with no free slot
  starting --> ready: provider running and Docker ok
  starting --> stopped: error or 5 minutes
  ready --> stopping: idleMinutes with no lease
  stopping --> stopped: provider stopped
  stopping --> ready: stop() fails
  ready --> stopped: run fails and VM not running
```

## Requirements

- R1. A runner with no `power` gives slots as before. The tests T12 and T13 pass with no change.
- R2. `acquire` on a `stopped` powered runner calls `start()` once, waits until `state()` is `running` and `health()` is ok, and then returns a lease on this runner. `onWait` runs during the wait at least once each second.
- R3. Two parallel `acquire` calls on a `stopped` runner with 2 slots call `start()` only once, and both get a lease.
- R4. If `start()` throws, each waiting `acquire` for this runner rejects with an error that contains "Cannot start the runner" and the runner name, and the pool state becomes `stopped`. A later `acquire` tries the start again.
- R5. If the VM is not ready in 5 minutes, each waiting `acquire` rejects with an error that tells the runner, the limit, the last provider state, and the last `health()` detail. The pool calls `stop()`.
- R6. After `idleMinutes` with no busy slot and no waiting `acquire`, the pool calls `stop()` once and the state becomes `stopped` after the provider tells `stopped`.
- R7. The pool does not call `stop()` while a lease is held, or while an `acquire` that accepts the runner waits.
- R8. An `acquire` during `stopping` waits until the provider tells `stopped`, then calls `start()` and returns a lease.
- R9. If a run on a powered runner fails and `state()` is not `running`, the run error starts with the eviction text, and the pool state is `stopped`. If `state()` is `running`, the run error does not change.
- R10. The constructor of `RunnerPool` accepts an optional `onPowerChange(name, state, at)` callback. The pool calls it at each change of the power state. `main.ts` logs each change.
- R11. `main.ts` makes a provider with `createPowerProvider` for each runner with `power`. For a VM that is not `running`, it calls neither `health()` nor `listOrphans()`. If `state()` throws, it logs the error and the state is `stopped`.
- R12. A VM that is `running` with an ok `health()` at the factory start is `ready` and stops after `idleMinutes` with no run.
- R13. A failed start fails the run with the message of R4 or R5, and "Retry" of the task runs the step again with a new bring-up.
- R14. An aborted `signal` ends the wait of an `acquire` with `AbortError` and does not cancel a bring-up that other runs wait for.

## Design

### Pool options

```ts
interface PoweredRunner { provider: PowerProvider; idleMinutes: number }
interface PoolOptions {
  power?: Map<string, PoweredRunner>;   // key: runner name
  onPowerChange?: (name: string, state: PoolPowerState, at: Date) => void;
  now?: () => Date;
  pollMs?: number;          // default 2000, the bring-up and stop poll
  startTimeoutMs?: number;  // default 300000
}
new RunnerPool(runners, store, options?)
```

- `PoolPowerState = 'stopped' | 'starting' | 'ready' | 'stopping'`, exported from `pool.ts`.
- `pool.initPower(name, state)` sets the start state from `main.ts` (`ready` starts the idle timer). Default for a powered runner: `stopped`.
- The timers use `setTimeout` and `abortableSleep`, so the tests use `vi.useFakeTimers()`.

### acquire

- The pool keeps a set of waiting `acquire` calls with their `accepts` function. Each loop iteration:
  1. Select a `ready` runner with a free slot, as now (fewest busy slots first).
  2. Else, if the waiting runs that accept a `stopped` or `stopping` runner are more than the free slots of the accepted `ready` and `starting` runners, begin the bring-up of the first such runner (in `factory.yaml` order).
  3. Else call `onWait()` and sleep 1 second.
- A bring-up is one promise for each runner. A failed bring-up stores its error with the set of waiters at that time; each such waiter rejects with it when no other accepted runner is `ready` or `starting`.
- The bring-up runs with no `signal` of a run. Its own deadline bounds each `state()` and `health()` call with `Promise.race`, so an SSH call to a booting VM cannot pass the 5 minutes.

### Idle timer

- Started when the busy count of a `ready` powered runner goes to 0 and no waiter accepts it, and after a `ready` set from the start. Cleared by a new lease, by a waiter that accepts the runner, and by a state change.

### Eviction

- `Lease` gets `checkPower(): Promise<string | null>`. For a runner with no `power` it returns `null`. Else it reads `state()`; if the state is not `running`, it sets the pool state `stopped` and returns the eviction text. An error of `state()` gives `null`.
- In `agent-step.ts`, `withRunnerSlot` gives the lease to `fn`. `runInSlot` calls `lease.checkPower()` when the attempt has an error and the signal is not aborted, and puts the text before the original error message.

### Factory start (`main.ts`)

- Before the health loop: for each runner config with `power`, `createPowerProvider(r.power)`. An error here (for example missing Azure variables) stops the factory start, as for other configuration errors.
- The health loop and the orphan loop skip a powered runner whose state is not `running`. A `running` runner with ok `health()` gets `pool.initPower(name, 'ready')`.
- `onPowerChange` logs `Runner <name>: power <state>.`

```mermaid
sequenceDiagram
  participant Run as Run A and Run B
  participant Pool
  participant VM as PowerProvider
  participant D as DockerRunner
  Run->>Pool: acquire (no free slot)
  Pool->>VM: state() = stopped
  Pool->>VM: start()
  loop each pollMs, until 5 minutes
    Pool->>VM: state()
    Pool->>D: health()
  end
  Pool-->>Run: lease (both runs)
  Run->>Pool: release
  Note over Pool: idleMinutes with no lease
  Pool->>VM: stop()
```

## Tests

In `apps/factory/test/pool.test.ts`, with a fake `PowerProvider` (a scripted list of states, call counters, a switch to throw) and a fake runner `health()`, with `vi.useFakeTimers()`:

- T12 and T13 stay with no change (R1).
- Start on demand: a `stopped` runner, `acquire` → one `start()`, lease after `running` and ok health; `onWait` was called (R2).
- One start for two parallel `acquire` calls on a runner with 2 slots (R3).
- `start()` throws → both waiters reject with "Cannot start the runner"; a next `acquire` calls `start()` again (R4, R13).
- The provider stays `starting` → reject after 5 minutes with the limit in the text; `stop()` called (R5).
- Idle stop: release, advance `idleMinutes` → `stop()` once, state `stopped`; `onPowerChange` gets `starting`, `ready`, `stopping`, `stopped` (R6, R10).
- No stop with a lease: hold the lease past `idleMinutes` → no `stop()` (R7).
- `acquire` during `stopping` → waits for `stopped`, then `start()`, then a lease (R8).
- Eviction: `checkPower()` with state `stopped` → eviction text and pool state `stopped`; with `running` → `null` (R9).
- Abort: an aborted waiter rejects with `AbortError`; the other waiter gets its lease (R14).
- `initPower('ready')` with no lease → `stop()` after `idleMinutes` (R12).

The `main.ts` change (R11) has no unit test: `main.ts` has no tests now. The check is the pool tests and a manual start with a stopped VM.

## Out of scope

- The power state in the database, the API, and the Runners page (story `power-dashboard`).
- SSH keys in `compose.yaml` and `README.md` (story `ssh-compose-docs`).
- Terraform (story `terraform-azure`).
- Changes to `PowerProvider`, `AzureVmProvider`, and `config.ts`.
- An automatic restart of a run after an eviction.
- An AWS EC2 provider.
