## Summary

**Problem**
- The repository check runs from a timer and from the "Recheck" button on the "Repositories" page. Nothing stops two checks at the same time.
- Then the factory sends each GitHub request two times, and the check that ends last writes the result.

**Idea**
- The check gets a memory of the check that runs now. A new call during a running check gets the same running check and waits for its result. It does not start a second one.
- After the check ends, the next call starts a new check. The poll of the issues already uses a similar guard.

**What the agent will do**
1. Move the repository check out of the start function in `apps/factory/src/main.ts` into a new class in `apps/factory/src/repo-checker.ts`, next to the poller, so that it can be tested alone.
2. Add the guard to this class, so that the timer and the button share one running check.
3. Let the class own its timer (start and stop), and connect it in `main.ts` and to the "Recheck" button.
4. Add unit tests in `apps/factory/test/repo-checker.test.ts`, and add the new part to `docs/ARCHITECTURE.md`.

**Result**
- Before: a click on "Recheck" during a timer check sends all GitHub requests two times. After: the click waits for the running check and shows its result.

**No change**
- The checks themselves, the GitHub requests, the database, the HTTP API, the dashboard, the issue poller, and the pipeline settings.

**Risks and assumptions**
- A click during a running check gets the result of the check that started before the click. A change on GitHub in that short time shows only at the next check. We accept this.

## Goal

Only one repository check runs at a time in one factory process. The check code is in its own module, not inside `main()`.

## Current behavior

- `apps/factory/src/main.ts` defines `checkRepositories` as a closure inside `main()`. For each repository in `config.repositories`, it calls `github.check(...)` with a pipeline validator (`buildPipeline`) and writes the result with `store.setRepoChecks`. An error for one repository is logged with the tag `checks`, and the loop continues.
- `main()` calls it once at the start, then each `config.checkIntervalSeconds` from `setInterval`. The HTTP route `POST /api/repositories/recheck` calls it through `deps.recheckRepositories` and waits for it.
- There is no guard. Two calls at the same time run two full loops in parallel.
- `Poller.pollAll` in `apps/factory/src/poller.ts` has a `running` flag, but it returns at once when a poll runs. For "Recheck" this is not sufficient, because the HTTP caller must wait for the result.

## Required behavior

- A call during a running check returns the promise of the running check. It does not call GitHub.
- A call after the end of a check starts a new check.
- The HTTP route waits for the shared check and then returns `{ ok: true }`, as now.

## Requirements

- R1. A new file `apps/factory/src/repo-checker.ts` exports a class `RepoChecker`. `main.ts` does not contain the check loop.
- R2. `RepoChecker.checkAll(): Promise<void>` runs the check of all repositories, with the same behavior as the current `checkRepositories` (same `github.check` arguments, same `store.setRepoChecks` writes, same log for an error, the loop continues after an error for one repository).
- R3. When `checkAll()` is called while a check runs, it returns the same promise object as the running call, and `github.check` is not called again.
- R4. When the running check ends (with success or with an error), the guard is cleared. The next `checkAll()` starts a new check and calls `github.check` again.
- R5. `checkAll()` never rejects because of an error from one repository (as now). If an unexpected error escapes the loop, the guard is still cleared (R4).
- R6. `RepoChecker.start()` runs one check at once and then one each `config.checkIntervalSeconds`. `RepoChecker.stop()` stops the timer. `main.ts` calls `start()` where it calls the check now, and `stop()` where it clears `checkTimer` now.
- R7. `main.ts` gives `() => checker.checkAll()` to `startHttpServer` as `recheckRepositories`. The HTTP server does not change.
- R8. `docs/ARCHITECTURE.md` has a row for `RepoChecker` in the table of parts.
- R9. `npm test` and `npm run typecheck` in `apps/factory` pass.

## Design

```ts
// apps/factory/src/repo-checker.ts
export interface RepoCheckerDeps {
  config: Config;
  store: Pick<Store, 'setRepoChecks'>;
  github: Pick<GitHubClient, 'check'>;
  agentNames: string[];               // Object.keys(agents) in main.ts
}

export class RepoChecker {
  private current: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  constructor(private readonly deps: RepoCheckerDeps) {}

  start(): void { void this.checkAll(); this.timer = setInterval(() => void this.checkAll(), ...); }
  stop(): void { if (this.timer) clearInterval(this.timer); }

  checkAll(): Promise<void> {
    if (this.current) return this.current;
    this.current = this.run().finally(() => { this.current = null; });
    return this.current;
  }

  private async run(): Promise<void> { /* the current loop from main.ts */ }
}
```

- `checkAll` is not `async`, so that it returns the same promise object (R3). An `async` function wraps the value in a new promise.
- The dependencies use `Pick<...>`, so that tests give small fakes and need no database and no network.
- The pipeline validator stays as now: `buildPipeline(text, { defaultAgent: agentFor(config, r), agents: agentNames, readFile: read, source: 'check', grantedSecrets: grantedSecrets(config, r) })`, with `PipelineError` mapped to its message.
- We share the promise and do not queue a second check. A queue adds state, and the running check is at most a few seconds old.

```mermaid
sequenceDiagram
    participant T as Timer
    participant B as Recheck button
    participant C as RepoChecker
    participant G as GitHub
    T->>C: checkAll()
    C->>G: check each repository
    B->>C: checkAll()
    C-->>B: same running promise
    G-->>C: results
    C-->>T: done
    C-->>B: done
```

## Tests

New file `apps/factory/test/repo-checker.test.ts` (vitest). Fakes: a `github.check` that waits for a promise that the test resolves, and a `store.setRepoChecks` that records calls. A config with two repositories.

- T1 (R3): call `checkAll()` two times before the fake resolves. Both return the same promise. `github.check` is called once for each repository, not two times.
- T2 (R4): after the first check ends, call `checkAll()` again. `github.check` is called again for each repository.
- T3 (R2, R5): `github.check` throws for the first repository. `checkAll()` resolves, and `setRepoChecks` is called for the second repository.
- T4 (R4, R5): `setRepoChecks` throws for all repositories. `checkAll()` resolves, and the next call starts a new check.
- T5 (R6): with fake timers, `start()` calls the check at once and again after `checkIntervalSeconds`. After `stop()`, no more calls.

## Out of scope

- A guard across many factory processes (only one process runs now).
- A change to the `Poller` guard.
- A change to the checks, the HTTP route, or the dashboard.
