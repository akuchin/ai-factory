## Summary

**Problem**
- The code that opens pull requests on GitHub and the two live dashboard streams have untested paths. Some tests break on a harmless SQL text change, but a renamed database or GitHub method still compiles.

**Idea**
- The tests run the real factory code with a fake GitHub client and a fake database, and the type checker compares each fake with the real interface. So a change of the interface stops the type check.
- The SQL text tests go away, and the same behavior gets tests on a real PostgreSQL. The stream tests read a real run log file.

**What the agent will do**
1. Add tests in `apps/factory/test/pull-request.test.ts` for PRs in more than one repository, the "no new commits" case, the issue comments, and the PR notes.
2. Add tests in `apps/factory/test/http.test.ts` for the run log stream and the board stream, and in `change-hub.test.ts` (the database change listener) for the message delivery.
3. Move the read tests from `store.test.ts` to `store-pg.test.ts` (the tests on a real PostgreSQL). Keep only the transaction tests.
4. Type the fakes in `test/helpers/activities-env.ts` and `http.test.ts` against the real interfaces. Record in `docs/ALTERNATIVES.md` why the activity tests keep a fake database.
5. Add `test/helpers/container-agent.ts` with the common Docker test setup, and use it in the three Docker test files.

**Result**
- Before: a rename compiles, a SQL text change fails a test, and no test opens PRs in two repositories. After: the rename stops the type check, the SQL text is free to change, and all PR paths have tests.

**No change**
- Production code, the workflow tests with stub activities, the gate tests in `.ai-factory/`, and CI.

**Risks and assumptions**
- The moved read tests run only with Docker or a test database (CI). They skip in the agent container.

## Goal

The tests cover the code that writes to GitHub and the two SSE streams. A change of a `Store` or `GitHubClient` signature breaks the compile of the tests (`pnpm -r typecheck`). The tests do not depend on SQL text. The Docker agent tests share one helper.

## Current behavior

- `test/pull-request.test.ts` has T1 to T8 for `commitSpec` and `openPullRequest` through `activityEnv()`. No test covers these cases:
  - The `with` repositories of `factory.yaml`: `skipEmpty`, `setTaskRepoPr`, the order of the PRs, `partOf`, and the list of related PRs.
  - The result "No PR: the task branches have no new commits."
  - The text of the issue comment for more than one PR.
  - The finding counts in the note.
  - `commitSpec` with no spec.
- `workflow.test.ts:83, 97` replaces `openPullRequest` and `commitSpec` with stubs. This is correct for the workflow logic.
- `/api/runs/:runId/events` (`src/http/server.ts:403`) has tests only for 400, for 404, and for the timer after a disconnect. No test checks the event IDs, `Last-Event-ID`, `?after=`, the `end` event, or the live tail. `/api/stream` has no test.
- `test/change-hub.test.ts` tests the reconnect (R1 to R9). No test checks that a notification goes to the subscribers, that an unsubscribe stops the delivery, or that `stop()` ends the connection.
- `test/store.test.ts` checks SQL fragments (`'where task_id = $1 and version = $2'`, `'order by id desc limit 1'`, the first three words of each statement, and the parameter arrays of `applyReplies`) against a fake `pg.Pool`. `store-pg.test.ts` does not cover `getSpecVersion`, `latestProblem`, `applyReplies`, or `saveSpec`.
- In `test/helpers/activities-env.ts`, the fake store is `Record<string, (...a: any[]) => unknown>` behind a `Proxy`. The fake GitHub client is `Record<string, unknown>`. Both go to `createActivities` as `as never`.
- `test/http.test.ts` uses `type Fake = Record<string, (...a: any[]) => unknown>` and `store as unknown as Store`.
- `docker-agent.test.ts`, `docker-copilot.test.ts`, and `docker-dind.test.ts` each have a copy of `dockerReady()`. The first two also repeat the fake CLI image build, the `git init` of the origin, and a full `AgentInput` literal.

## Required behavior

The tests that the requirements list exist and pass. The type check fails when the test fakes and the real interfaces differ. Production code does not change.

## Requirements

PR write code (`test/pull-request.test.ts`, through `activityEnv()`):

- R1: A task with one `with` repository that has new commits on `factory/<issue>` gets two `upsertPullRequest` calls. The `with` repository comes first. Its body contains `Part of <repo>#<issue>.`. The main PR body has the section `## Related pull requests` with the PR of the `with` repository. `setTaskRepoPr` records the PR of the `with` repository, and `setTaskPr` records the main PR.
- R2: A `with` repository with no new commits on the task branch gets no push and no `upsertPullRequest` call (`skipEmpty`).
- R3: A task with no main task branch, and with `with` branches that have no new commits, returns the note `No PR: the task branches have no new commits.`. It publishes the status `pr_ready` and calls no `setTaskPr`.
- R4: When two PRs are new, the issue gets one comment. The comment contains "in each changed repository" and one line for each PR URL. When only the main PR is new, the comment is `AI Factory opened a PR: <url>` (or `a draft PR` for a draft), with the task page URL.
- R5: The note counts the findings. Draft with one blocking finding and one note: `Open findings: 1. Review notes: 1.` Non-draft: `Open findings: 0.` The simulated note for a draft also contains the open findings count.
- R6: An error of `github.comment` in the announcement does not stop the activity. The status label is still recorded in the store.
- R7: `commitSpec` with no spec version throws a non-retryable `ApplicationFailure` with `is not the last version (v0)`.

Streams (`test/http.test.ts`, with a real log file):

- R8: A run whose log ends with `run.finished` gives all events in order. Each event has `id: <seq>`. Then the stream sends `event: end`, and the response ends.
- R9: With the header `Last-Event-ID: N`, the stream sends only the events with `seq > N`. With `?after=N` and no header, the result is the same. When both are present, the header wins.
- R10: For a run that is not finished, an event that is added to the log after the connect arrives in the stream. After the test adds `run.finished`, the stream sends `event: end` and ends.
- R11: The existing two tests for a closed client stay and pass.
- R12: `/api/stream` sends `{"type":"tasks"}` first, then each message of the `ChangeSource`. After the client closes the connection, the unsubscribe function of the source has been called one time.

ChangeHub (`test/change-hub.test.ts`):

- R13: A notification with the payload `runners` on the current connection gives `{type: 'runners'}` to each subscriber.
- R14: After the unsubscribe function is called, that subscriber gets no more messages. The other subscribers still get them.
- R15: `stop()` calls `end()` on the current connection one time.

Store (`test/store.test.ts`, `test/store-pg.test.ts`):

- R16: `store.test.ts` has no test that checks the SQL text or the parameter arrays of a data statement. The tests "Store one-row reads" and "Store.applyReplies" go away.
- R17: The transaction and release tests stay in `store.test.ts`: syncRepositories, syncRunners, finishRun, the comment notifications, and T14 to T16. They check only the control statements (`begin`, `commit`, `rollback`, `pg_notify`), their order, and the release count. They do not check words such as `update runs set`.
- R18: `store-pg.test.ts` tests these methods on PostgreSQL:
  - `getSpecVersion`: a row and `null`.
  - `latestProblem`: the last problem and `null`.
  - `applyReplies`: replies for two comments. A comment with no reply gets the text "The agent gave no reply to this comment." An empty map changes nothing.
  - `saveSpec`: it returns version 1, then version 2, for one task, and starts again at 1 for another task. `latestSpec` returns the last version.

Typed fakes:

- R19: The fake store in `activities-env.ts` uses `satisfies Pick<Store, K>`, where `K` is the union of the methods that it implements. It has no `any`. The `Proxy` that names a missing method can stay.
- R20: The fake GitHub client in `activities-env.ts` (with `recordingGitHub()`) uses `satisfies Pick<GitHubClient, ...>` for the methods that it implements. The `github` option of `ActivityEnvOptions` is `Partial<Pick<GitHubClient, ...>>`, not `Record<string, unknown>`.
- R21: The fake store in `http.test.ts` uses `satisfies Pick<Store, K>`, and the `store` option of `setup()` is `Partial<Pick<Store, K>>`. The `Fake` type with `any` goes away.
- R22: Each test file has at most one cast from a fake to `Store` or `GitHubClient`, in one helper next to the fake. No `as never` for the store or the GitHub client is left in `activities-env.ts`.
- R23: Acceptance check. If the name of a Store method in a fake changes to a name that `Store` does not have, `pnpm -r typecheck` fails. If a parameter type changes so that it does not match `Store`, the check also fails. The same is true for a `GitHubClient` method. The agent tries this one time and reverts it. It writes the result in the notes, not in a test.

Docker helper:

- R24: `apps/factory/test/helpers/container-agent.ts` exports:
  - `dockerReady(): boolean` (true when the image `factory/agent-base:1` exists).
  - `buildFakeCliImage(name, script): string`. It builds an image from `factory/agent-base:1` with `script` in `/usr/local/bin/<name>` (mode 755) and returns the image tag.
  - `makeOrigin(dir, files, branch = 'main'): string`. It makes a Git repository with one commit of `files` and returns its path.
  - `agentInput(overrides): AgentInput`, with the defaults of the current literals: issue `owner/demo`, round 0, attempt 1, empty lists, `null` fields, and the spec `# Spec\n\nR1: hello.txt exists.\n`.
- R25: `docker-agent.test.ts`, `docker-copilot.test.ts`, and `docker-dind.test.ts` use the helper. They contain no own `dockerReady`, no `docker build` call, and no `git init` of an origin. The tests check the same things as before.

Documents:

- R26: `docs/ALTERNATIVES.md`, section "Dogfooding" (or a new short section "Tests"), gets this entry: "The activity tests on the PostgreSQL helper, not on `activities-env.ts`. Not selected: the code agent container of the factory has no Docker and no PostgreSQL, so these tests would skip in the factory runs. `store-pg.test.ts` tests the store behavior that the fake copies (for example the version count of `saveSpec`)."

## Design

- PR tests: extend `activityEnv()` with an option `withRepos?: string[]`. It does these things:
  - Adds `with:` entries to the generated `factory.yaml`.
  - Makes one bare origin for each repository. The `GitMirror` resolver selects the origin by repository name.
  - Lets the test set the result of `listTaskRepos`. Expose `taskRepos` from `memoryStore()`.
  - Records `setTaskRepoPr`.

  To make new commits on a `with` branch, the test uses `mirror.commitFile` on that repository, or a `GitEditAgent`. Read the `with` schema in `src/config.ts:170`. `recordingGitHub()` returns the PR number and URL for each call (for example 7, 8, ...) and the repository, so R1 can tell the PRs apart.
- Run stream tests: write the log with `RunEventLog` from `src/events/log.ts` in a temporary folder. `getRun` returns `{ id, logPath }`. Use a listening app and `node:http` (as the closed-client tests do) to read the SSE text. `app.inject` waits for the end of the response, so it is good only for a finished run (R8, R9). For R10, use the listening app and append to the log while the client reads. The poll interval is 300 ms, so wait for the text with a timeout, not for a fixed time.
- Board stream test (R12): pass a `ChangeSource` fake that stores the subscriber and counts the unsubscribe calls.
- Typed fakes: a typed fake must return the real row types. Where a test needs only a part of a row, add small row factories in the test helper (for example `taskRow(overrides)`), not casts in each fake. One documented helper such as `asStore(fake: Pick<Store, K>): Store` does the single cast (R22). `Deps.github` is the class `GitHubClient`, so `Pick` of its public members works.
- The fake store in `activities-env.ts` stays. See R26 and "Dogfooding" in `docs/ALTERNATIVES.md`: PGlite was not selected for the same reason. R18 checks against the real store the behavior that the fake copies.
- The gate tests in `.ai-factory/gates/` do not import `test/helpers/`, so the changes do not touch them.

## Tests

- `pnpm -r typecheck` and `pnpm --filter ./apps/factory test` pass.
- R1 to R7: new cases in `pull-request.test.ts`. T1 to T8 stay.
- R8 to R12: new `describe` blocks in `http.test.ts`.
- R13 to R15: new cases in `change-hub.test.ts`.
- R16 to R18: changed `store.test.ts` and new cases in `store-pg.test.ts`. These cases skip with no Docker or `FACTORY_TEST_DATABASE_URL`, and they run in CI.
- R19 to R23: the type check. The agent does the manual check of R23 one time.
- R24 and R25: the Docker tests skip with no `factory/agent-base:1`, as before. With the image, they pass as before.

## Out of scope

- Changes to the production code in `src/`.
- Replacing the stub activities in `workflow.test.ts`. They test the workflow logic. The new activity tests cover the real activities.
- Changes to `.ai-factory/` and `.github/workflows/`.
- Typing `Config` and the Temporal client fakes in `http.test.ts`.
- A test of the 15-second keep-alive comment of `/api/stream`.
- PGlite or another in-process PostgreSQL (see `docs/ALTERNATIVES.md`).
