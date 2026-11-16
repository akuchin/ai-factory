## Summary

**Problem**
- When a person clicks "Stop" during a file copy into the container, the next setup, install, or prepare command still starts and runs to its end, sometimes until its full time limit.
- The stop takes effect only after that command ends.

**Idea**
- The code listens for the "stop" event. But it adds the listener after the stop already happened, and an event that already fired does not fire again.
- We add a check at the start of each command function: if the run is already stopped, the function rejects at once with the usual "cancelled" error and starts no process.

**What the agent will do**
1. Add the check to the start of the command function and of the low-level Docker call in `apps/factory/src/runner/docker.ts`, so that no `docker` process starts after a stop.
2. Add the check to the start of the time-limited command function in `apps/factory/src/runner/exec-with-timeout.ts`, so that the prepare script and the check do not start after a stop.
3. Add tests for the three functions in `apps/factory/test/`.

**Result**
- "Stop" during a copy: the next command runs to its end → the next command does not start, and the run stops at once.

**No change**
- The stop of a command that is already running (a container kill), the time limit, the simulated runner, the Stop and Cancel buttons, and the task states.

**Risks and assumptions**
- Callers check the stop state of the run, not the error type. The new error is the same "cancelled" error that the code already uses.
- No decision of `docs/DECISIONS.md` changes.

## Goal

A runner call with an aborted signal does not start a process. It rejects with `AbortError` from `apps/factory/src/util.ts`.

## Current behavior

- `addEventListener('abort', ...)` does not call the listener when the signal is already aborted.
- `DockerRunner.call` (`apps/factory/src/runner/docker.ts:82-83`) spawns `docker` and adds the listener that kills the child. With an aborted signal, the child runs to its end.
- `DockerRunner.exec` (`docker.ts:227-231`) adds the listener that sends `docker kill`. With an aborted signal, `docker kill` is not sent, and `docker exec` runs to its end.
- `execWithTimeout` (`apps/factory/src/runner/exec-with-timeout.ts:49-50`) links the parent signal to an inner controller. With an aborted parent signal, the inner signal is not aborted. The command runs until it ends or until `maxSeconds`. Only after that, line 67 throws `AbortError`.
- Example: "Stop" during `copyIn` in `apps/factory/src/agent/container-agent.ts` (lines 307 and 352). The next `exec` starts with an aborted signal.

## Required behavior

Each of the three functions checks the signal before it does other work. If the signal is aborted, the function rejects with `new AbortError()` and spawns no process, starts no timer, and adds no listener.

## Requirements

- R1. `DockerRunner.exec` with an aborted `opts.signal` rejects with an `AbortError` (`name === 'AbortError'`, instance of the class in `src/util.ts`). It spawns no `docker` process: not `docker exec` and not `docker kill`.
- R2. `DockerRunner.call` with an aborted `opts.signal` rejects with an `AbortError` and spawns no `docker` process. A call without a signal works as before.
- R3. `execWithTimeout` with an aborted `o.signal` rejects with an `AbortError` and does not call `runner.exec`. It starts no timer.
- R4. With a signal that is not aborted, the behavior of the three functions does not change. The current tests pass with no change.
- R5. An abort during a running command works as before: `exec` sends `docker kill`, `call` kills the child, and `execWithTimeout` aborts the inner signal.

## Design

- Use the first option of the issue: a guard at the start of each function. Do not add an `onAbort` helper. Each function has one listener, and a guard is shorter and easier to read.
- Throw `new AbortError()` from `src/util.ts`, not `signal.throwIfAborted()`. `throwIfAborted()` throws `signal.reason`, which is a `DOMException` and not the factory class. `abortableSleep` in `src/util.ts` uses the same guard.
- `DockerRunner.exec`: as the first statement, `if (opts.signal.aborted) throw new AbortError();`. The function is `async`, so this gives a rejected promise.
- `DockerRunner.call`: in the Promise executor, before `spawn`: `if (opts.signal?.aborted) return reject(new AbortError());`.
- `execWithTimeout`: as the first statement, `if (o.signal.aborted) throw new AbortError();`. This is before `setTimeout`, so no timer stays.
- Between the guard and `addEventListener`, the code is synchronous. An abort cannot occur in this gap.

```mermaid
flowchart TD
  A[Function starts] --> B{Signal aborted?}
  B -- yes --> C[Reject with AbortError, no process]
  B -- no --> D[Add abort listener]
  D --> E[Start the command]
```

## Tests

- `apps/factory/test/exec-with-timeout.test.ts`: a fake runner that counts `exec` calls. Call with an aborted signal. Expect a rejection with `AbortError` and zero calls (R3).
- New file `apps/factory/test/docker-abort.test.ts`. Use a fake `docker` program on `PATH` that writes its arguments to a log file, as in `test/docker-remove.test.ts`.
  - `exec` with an aborted signal: expect a rejection with `AbortError` and an empty log (R1).
  - `call` with an aborted signal (call the private method through a type cast): expect a rejection with `AbortError` and an empty log (R2).
  - `exec` with a signal that is not aborted: expect the exit code of the fake program and one `exec` line in the log (R4).
- The current tests stay and pass (R4, R5). Run `pnpm test` and the linter.

## Out of scope

- An `onAbort` helper for other places.
- Abort checks in `copyIn`, `copyOut`, and `start`. They do not get a signal now.
- The simulated runner. `abortableSleep` already checks an aborted signal.
- Changes to `docs/DECISIONS.md`, `docs/PIPELINE.md`, and the pipeline settings.
