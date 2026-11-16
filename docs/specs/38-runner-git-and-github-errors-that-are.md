## Summary

**Problem**
- Some Git, Docker and database errors are hidden: the operator sees "the branch does not exist" and not the real error.
- A failed run start can leave a container, a busy runner slot, or a broken database connection until a restart.

**Idea**
- Git reports "the ref does not exist" with one exit code. Only this code means "missing"; all other Git errors go to the run.
- Each failure path cleans up what it made (run containers, slot count, database connection), and a cleanup error does not hide the first error. The wait for the Docker helper container of a run (a Docker daemon for the tests) stops on a cancel or when that container stops.

**What the agent will do**
1. Add a Git error with the exit code in `apps/factory/src/git/mirror.ts` and use it in the branch lookups, so only a missing ref means "no branch".
2. Change the container start in `apps/factory/src/runner/docker.ts` (and pass the cancel signal from `runner/types.ts` and `temporal/activities.ts`), so a failed start always removes the run containers and a cancel or a stopped helper ends the wait at once.
3. Undo the slot count in `apps/factory/src/runner/pool.ts` when the database write fails, and keep the first error and close the broken connection in `apps/factory/src/db/store.ts`.
4. Add unit tests for each change.

**Result**: corrupt mirror: silent "no branch" → run fails with the Git error; failed start or cancel: container and busy slot stay → removed and free at once.

**No change**: the orphan sweep at the factory start, fetch, push, bundles, the database schema, the pipeline, `docs/DECISIONS.md`.

**Risks and assumptions**: after a failed transaction the pool opens a new connection (rare, small cost). Exit code 1 of the Git ref check means only "missing or invalid ref".

## Goal

Errors of the mirror, the Docker runner, the runner pool, and the store transaction must reach the caller with their real text. A failed operation must not leave a container, a busy slot, or a broken database client.

## Current behavior

- `GitMirror.git()` (`apps/factory/src/git/mirror.ts`) rejects with a plain `Error`. The exit code is only in the message text.
- `GitMirror.tip()` catches all errors and returns `null`. A missing mirror folder (spawn error), a corrupt repository (exit code 128), or a missing git program become "the branch does not exist". The activity `prepareRepository` then makes a bundle with no task branch.
- `GitMirror.commitFile()` catches all errors of the branch lookup and uses `baseRef` as the parent. A real error makes a commit on the wrong parent, or a later error with a wrong text.
- `DockerRunner.start()` (`apps/factory/src/runner/docker.ts`) calls `removeRun` after a failed `docker run` only when `spec.docker` is set. `docker run` can create the container and then fail to start it (for example a bad volume or a bad entrypoint). The container stays until the orphan sweep at the next factory start.
- If `removeRun` throws in the failure path, its error replaces the start error.
- `startDind()` has no signal. It waits with `setTimeout`, so a cancel does not stop it. It polls `docker exec ... docker version` for 60 s also when the sidecar container already stopped.
- `Runner.start(spec, emit)` takes no signal. `executeInWorkspace` in `apps/factory/src/temporal/activities.ts` has the signal but cannot pass it.
- `RunnerPool.acquire()` (`apps/factory/src/runner/pool.ts`) increments `busy` and then awaits `store.setRunnerBusy`. If that call throws, the count stays high and no lease is returned. The slot is lost until a restart. The code has 4 copies of `this.busy.get(name) ?? 0` (one with `?? 1`).
- `Store.transaction()` (`apps/factory/src/db/store.ts`) awaits `rollback` in `catch`. If `rollback` throws, that error replaces the first error. `finally` calls `client.release()` with no argument, so a broken client goes back to the pool. `db/migrations.ts` does this correctly with `client.release(failure)`.

## Required behavior

- Git errors carry the exit code. Only exit code 1 of `rev-parse --verify --quiet` means "the ref does not exist".
- A failed `start` removes all containers and the network of the run, with and without a sidecar. The caller gets the start error, not the cleanup error.
- `start` takes the cancel signal. A cancel stops the sidecar wait and the docker commands of the start. The cleanup still runs.
- The sidecar wait stops at once with a clear error when the sidecar container does not run.
- A failed `setRunnerBusy` in `acquire` restores the count.
- A failed transaction gives the first error to the caller and destroys the client.

## Requirements

R1. `mirror.ts` exports a class `GitError extends Error` with the fields `exitCode: number | null` and `args: string[]`. `git()` rejects with a `GitError` for a non-zero exit code (`exitCode` is the code) and for a spawn error (`exitCode` is `null`). The message texts stay as now.

R2. `tip(repo, branch)` returns the commit when the branch exists, and `null` when `git rev-parse --verify --quiet` fails with `exitCode === 1`. For each other error, `tip` rejects with that error.

R3. `commitFile` uses `baseRef` as the parent only when the branch lookup fails with `GitError` and `exitCode === 1`. For each other error of the branch lookup, `commitFile` rejects with that error and makes no commit.

R4. `tip` and `commitFile` use one private helper for the lookup "commit of a ref, or null if missing". The helper implements R2.

R5. `Runner.start` has the signature `start(spec: WorkspaceSpec, emit: Emit, signal?: AbortSignal): Promise<Workspace>`. `DockerRunner` and `SimulatedRunner` implement it. `executeInWorkspace` passes `control.signal`.

R6. In `DockerRunner.start`, if the signal is already aborted, `start` rejects with `AbortError` and starts no docker process. The signal goes to `network create`, the sidecar `docker run`, each poll command, the wait between polls, and the workspace `docker run`.

R7. When `docker run` of the workspace returns a non-zero exit code, or when the call rejects (for example abort or spawn error), `start` calls `removeRun(spec.runId)`. This is true with and without `spec.docker`.

R8. When `startDind` fails or is aborted, `start` calls `removeRun(spec.runId)`. (This is the current behavior. It must stay.)

R9. `removeRun` in the failure path gets no signal, so it runs also after a cancel. If `removeRun` throws, `start` emits a runner log line with level `warn` and the cleanup error text, and rejects with the first error (the start error or the `AbortError`).

R10. `startDind` waits between the polls with `abortableSleep(1000, signal)`. After a cancel, it rejects with `AbortError` within about 1 s.

R11. When a poll fails, `startDind` runs `docker inspect -f {{.State.Running}} <name>-docker`. If the output is `false`, or the inspect fails, `startDind` rejects at once with the error "The Docker daemon of the run stopped before it was ready." plus the inspect error text if there is one. It does not wait for the 60 s limit.

R12. `RunnerPool` has a private helper `count(name: string): number` that returns `this.busy.get(name) ?? 0`. The 4 copies of `?? 0` / `?? 1` use it. In `release`, the new value stays `Math.max(0, count - 1)`.

R13. In `acquire`, if `store.setRunnerBusy` throws, the pool sets the count of the runner back to the value before the increment and rejects with the store error. A later `acquire` can use the slot.

R14. In `Store.transaction`, on failure: `await client.query('rollback').catch(() => undefined)`, then `throw` the first error. `finally` calls `client.release(failure)`, where `failure` is the first error (an `Error`) on failure and `undefined` on success. The pattern is the same as in `db/migrations.ts`.

## Design

### Git

```ts
export class GitError extends Error {
  constructor(message: string, readonly args: string[], readonly exitCode: number | null) { super(message); this.name = 'GitError'; }
}
```

- `child.on('error')` rejects with `new GitError('Cannot start git: …', args, null)`.
- `child.on('close')` rejects with `new GitError('git <cmd> failed (exit code N): …', args, code)`.
- A private helper `revIfExists(dir, ref): Promise<string | null>` runs `rev-parse --verify --quiet <ref>`. It catches only `err instanceof GitError && err.exitCode === 1` and returns `null`. It throws all other errors.
- `tip` runs `revIfExists(this.path(repo), 'refs/heads/<branch>')` in `serial`.
- `commitFile`: `const old = await revIfExists(dir, 'refs/heads/<branch>'); const parent = old ?? await git(dir, ['rev-parse', '--verify', baseRef]);`. Then `old || '0'.repeat(40)` in `update-ref` stays as now (`old ?? ''`).
- A missing mirror folder: `spawn` with a missing `cwd` emits `error` (ENOENT). This becomes `GitError` with `exitCode: null`, so `tip` rejects.

### Docker start

```mermaid
flowchart TD
  A[start] --> B{signal aborted?}
  B -- yes --> X[reject AbortError]
  B -- no --> C{spec.docker?}
  C -- yes --> D[startDind with signal]
  D -- fails --> R[removeRun, keep first error]
  C -- no --> E[docker run workspace with signal]
  D -- ok --> E
  E -- exit 0 --> OK[return workspace]
  E -- non-zero or reject --> R
  R --> Y[reject first error]
```

- Wrap the body after the abort check in `try { … } catch (err) { await this.cleanupAfterFailedStart(spec.runId, emit); throw err; }`. The helper calls `removeRun` and catches its error (R9).
- `startDind(name, labels, emit, signal)`. In the loop: `call(['exec', …], { signal })`. If exit code is not 0: `call(['inspect', '-f', '{{.State.Running}}', name + '-docker'], { signal })`. If exit code is not 0 or the output is not `true`, throw (R11). Then `await abortableSleep(1000, signal)`.
- `call` already rejects with `AbortError` when the signal is aborted before the spawn. A command that is running gets SIGTERM and resolves with a non-zero code. After each call, if `signal?.aborted`, throw `new AbortError()`, so that an abort does not look like a docker error.
- The hint text for a missing image stays.

### Pool

```ts
private count(name: string): number { return this.busy.get(name) ?? 0; }
…
const before = this.count(runner.name);
this.busy.set(runner.name, before + 1);
try { await this.store.setRunnerBusy(runner.name, before + 1); }
catch (err) { this.busy.set(runner.name, this.count(runner.name) - 1); throw err; }
```

The undo subtracts 1 from the current value, not sets `before`. Another `acquire` or `release` can change the count while the store call waits.

### Store transaction

```ts
let failure: Error | undefined;
try { … } catch (err) {
  failure = err instanceof Error ? err : new Error(String(err));
  await client.query('rollback').catch(() => undefined);
  throw err;
} finally { client.release(failure); }
```

`pg` destroys a client when `release` gets a truthy value. The pool opens a new connection later.

### Documents

- No change to `docs/DECISIONS.md`, `docs/ALTERNATIVES.md`, or `docs/PIPELINE.md`. This is error handling inside the selected design.

## Tests

All tests are unit tests. They do not need Docker or PostgreSQL. They need the `git` program, as the other tests do.

New file `apps/factory/test/mirror.test.ts` (a local bare repository in a temp folder, `GitMirror` with a local `remoteUrl`):
- T1 (R2): `tip` returns the commit of an existing branch, and `null` for a missing branch.
- T2 (R1, R2): `tip` for a repository whose mirror folder does not exist rejects with `GitError` and `exitCode === null`.
- T3 (R2): `tip` for a mirror folder that is not a Git repository (an empty folder, or `HEAD` removed) rejects with `GitError` and `exitCode` not equal to 1.
- T4 (R3): `commitFile` on a missing branch makes a commit whose parent is `baseRef`.
- T5 (R3): `commitFile` on a corrupt mirror rejects with the Git error. No ref changes.

New file `apps/factory/test/docker-start.test.ts` (a fake `docker` program, as in `docker-remove.test.ts`; the script reads its behavior from files in its folder):
- T6 (R7): `docker run` exits with 125 and no `spec.docker`. `start` rejects with "Cannot start the container", and the log has `ps --all --filter label=ai-factory.run=<runId> …` and `rm --force --volumes <id>`.
- T7 (R9): as T6, but `ps` fails. `start` rejects with the start error (not the `ps` error), and a `warn` log event has the cleanup error.
- T8 (R6): `start` with an aborted signal rejects with `AbortError` and runs no docker command.
- T9 (R10, R8): `spec.docker: true`, `exec` always fails, `inspect` prints `true`. Abort the signal after the first poll. `start` rejects with `AbortError` in less than 2 s, and `removeRun` runs.
- T10 (R11): `spec.docker: true`, `exec` fails, `inspect` prints `false`. `start` rejects with "stopped before it was ready" in less than 2 s, and `removeRun` runs.
- T11 (R6): a successful start with `spec.docker: true` (exec succeeds at once) returns the workspace. The existing tests `docker-abort.test.ts` and `docker-remove.test.ts` stay green.

New file `apps/factory/test/pool.test.ts` (a fake store object with `setRunnerBusy`):
- T12 (R13): the first `setRunnerBusy` throws. `acquire` rejects with that error. A runner with 1 slot then gives a lease to the next `acquire` at once.
- T13 (R12): acquire and release give the counts 1 and 0 to `setRunnerBusy`. A double `release` does not go below 0.

In `apps/factory/test/store.test.ts` (the existing fake `pg.Pool`; extend `release` to record its argument):
- T14 (R14): a query in `syncRepositories` throws error A and `rollback` throws error B. The call rejects with A. `release` gets A.
- T15 (R14): a successful transaction calls `release` with `undefined`.
- T16 (R14): a query throws and `rollback` succeeds. The call rejects with the query error, and `release` gets that error.

Also: `pnpm typecheck` and `pnpm test` pass. The simulated runner and the test fakes of `Runner` compile with the new optional parameter.

## Out of scope

- The orphan sweep at the factory start.
- Retries of Git or Docker commands.
- The error handling of `fetch`, `bundle`, `importBranch`, `log`, `changedFiles`, and `push`. They already reject with the Git error.
- A persistent slot count across factory processes.
- Docker logs of a stopped sidecar in the error text.
