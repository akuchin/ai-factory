## Summary

**Problem**
- When the database is not available, one failed write in the poller can stop the full factory process. The operator sees the factory go down, and no new issues become tasks.

**Idea**
- The poller (the timer that reads the labeled issues from GitHub) starts each poll in the background, and nothing catches an error of the poll. Node stops the process on such an error.
- We catch each error at the start of the background poll and write it to the log. We also catch a failed write of the poll result for each repository, so the poll continues with the next repository. The next poll on the timer runs as usual.

**What the agent will do**
1. Add an error handler that writes to the log to the first poll and to the timer poll in `apps/factory/src/poller.ts`, so that a failed poll cannot stop the process.
2. Catch a failed write of the poll result (the "last poll" status of a repository in the database) in the loop in `apps/factory/src/poller.ts`, so that one failed write does not stop the poll of the other repositories.
3. Add a new test file `apps/factory/test/poller.test.ts` that simulates a database that fails.

**Result**
- Before: the database is down → the factory process stops. After: the database is down → the factory writes the error to the log, continues, and polls again on the next timer tick.

**No change**
- The repository checker (`repo-checker.ts`): it already catches all its errors.
- The GitHub calls, the start of workflows, the dashboard, and the database code.
- No decision in `docs/DECISIONS.md` changes.

**Risks and assumptions**
- Assumption: a log line is sufficient. The dashboard does not show the failed write, because the write to the database is the part that failed.

## Goal

A database error in the poller does not stop the factory process. The poller logs the error and the next poll runs.

## Current behavior

- `Poller.start()` (`apps/factory/src/poller.ts:25-28`) calls `void this.pollAll()` for the first poll and in the `setInterval` callback. Nothing handles a rejection of the promise.
- In the `catch` block of the loop (`poller.ts:42-45`), `await this.store.setRepoPoll(repo.repo, errorMessage(err))` can throw (for example, Postgres is not available). Then the loop stops and `pollAll()` rejects. The other repositories are not polled.
- `await this.store.notify('repositories')` (`poller.ts:49`) can also throw. Then `pollAll()` rejects.
- `apps/factory/src` has no `unhandledRejection` handler. Node stops the process on an unhandled rejection.
- The `finally` block sets `running = false`, so a later poll can run. But the process is already stopped.

## Required behavior

- A rejection of `pollAll()` from `start()` or from the timer goes to `log('poller', ...)`. The process continues.
- A failed write of the poll result for one repository goes to the log. The loop continues with `followPrs` for this repository and with the next repository.
- The next timer tick runs a new poll.

## Requirements

- R1: `start()` calls `this.pollAll().catch((e) => log('poller', errorMessage(e)))` for the first poll. The `setInterval` callback uses the same call. No call of `pollAll()` in `start()` can give an unhandled rejection.
- R2: In `pollAll()`, the write of the poll result in the `catch` block (`setRepoPoll(repo.repo, errorMessage(err))`) has a `.catch` that logs the error with the repository name. A failure of this write does not stop the loop.
- R3: When `setRepoPoll` always throws, `pollAll()` resolves (does not reject), and the poller calls `github.listLabeledIssues` for each configured repository and `store.listFollowedPrs` for each configured repository.
- R4: When `setRepoPoll` throws, the poller writes a log line with the scope `poller` that contains the error message.
- R5: When `pollAll()` rejects (for example, `store.notify` throws), `start()` gives no unhandled rejection, and the next timer tick calls `pollAll()` again and polls the repositories again.
- R6: After a failed `pollAll()`, the `running` flag is `false`, so the next poll is not skipped. (The `finally` block already does this; the test checks it.)
- R7: The behavior when the database works does not change: on success, `setRepoPoll(repo, null)` is called once for each repository and `notify('repositories')` is called once for each poll.

## Design

- Change only `apps/factory/src/poller.ts`.
- `start()`:
  ```ts
  start(): void {
    const run = () => void this.pollAll().catch((err) => log('poller', errorMessage(err)));
    run();
    this.timer = setInterval(run, this.config.pollIntervalSeconds * 1000);
  }
  ```
- In the loop:
  ```ts
  } catch (err) {
    log('poller', `${repo.repo}: ${errorMessage(err)}`);
    await this.store
      .setRepoPoll(repo.repo, errorMessage(err))
      .catch((e) => log('poller', `${repo.repo}: cannot save the poll result: ${errorMessage(e)}`));
  }
  ```
- If `setRepoPoll(repo, null)` on the success path throws, the existing `catch` block handles it: it logs and tries to save the error, and that write is now guarded.
- `store.notify('repositories')` stays as it is. If it throws, `pollAll()` rejects and the handler in `start()` logs it (R1, R5). This keeps `pollAll()` simple and gives the same result for the operator.
- Do not add a global `unhandledRejection` handler. The fix is local to the poller, as the issue asks.

## Tests

New file `apps/factory/test/poller.test.ts` (vitest). Use stubs, like `repo-checker.test.ts`: a `config` with two repositories (`o/a`, `o/b`) and `pollIntervalSeconds: 30`; a `store` stub with `vi.fn` for `setRepoPoll`, `notify`, `syncLabelPresence` (resolves `false`), `ensureTask`, `markWorkflowStarted`, `setLabeledAt`, and `listFollowedPrs` (resolves `[]`); a `github` stub with `listLabeledIssues` (resolves `[]`), `labeledAt`, and `pullRequestEnd`; a `temporal` stub with `workflow.start`. Spy on `console.log` to check the log lines (`log` writes `[poller] <message>`).

- T1 (R2, R3, R4): `setRepoPoll` always rejects with `Error('db down')`. `await poller.pollAll()` resolves. `listLabeledIssues` and `listFollowedPrs` are called 2 times (one time for each repository). A `poller` log line contains `db down`.
- T2 (R1, R5, R6): `notify` rejects with `Error('db down')`. Use fake timers. Call `poller.start()`, flush the promises, and check that a `poller` log line contains `db down`. Advance the timers by 30 s and check that `listLabeledIssues` is called again (4 calls in total). Call `poller.stop()` at the end. Vitest fails a test on an unhandled rejection, so this test also checks that there is none.
- T3 (R7): all stubs resolve. `await poller.pollAll()`. `setRepoPoll` is called with `('o/a', null)` and `('o/b', null)`. `notify` is called one time with `'repositories'`.

Run `pnpm lint`, `pnpm typecheck`, and `pnpm test` at the root. All pass.

## Out of scope

- `RepoChecker.start()` in `repo-checker.ts`. Its body catches all errors now.
- A global `unhandledRejection` handler in `main.ts`.
- Display of a database error on the dashboard.
- Changes to `followPrs`, `pollRepo`, and `readLabelTime`. They already catch their errors, or their errors go to the `catch` block of the loop.
