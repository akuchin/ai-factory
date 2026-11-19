## Summary

**Problem**
- The factory reads `factory.yaml` one time at the start. Each part keeps its own copy, so a change of the file has no effect until a restart.

**Idea**
- One shared object keeps the current configuration. Each part asks this object for the configuration at each operation, and does not keep its own copy.
- The object can swap the configuration in one step and tell the interested parts about the swap. The poll and check timers restart with the new intervals, and the repository list in the database is updated. This story only prepares the swap; the later stories call it.

**What the agent will do**
1. Add the shared configuration object in `apps/factory/src/config-holder.ts`, with a list of listeners that react to a swap.
2. Change `main.ts` to make this object one time and give it to the activities (the steps that Temporal, the workflow engine, runs), the poller, the repository checker, the HTTP server, and the GitHub client.
3. Change `poller.ts` and `repo-checker.ts` to read the configuration at each run and to restart their timers when an interval changes.
4. Change `github/github.ts` to read the "GitHub writes on/off" setting at each write, and `http/server.ts` to read the configuration at each request.
5. In `main.ts`, after a swap, update the repository list in the database, check only the new or changed repositories, and log the added and removed ones.
6. Add a note to "Factory configuration" in `docs/DECISIONS.md`.

**Result**
- Before → after: the operator sees no difference. The factory starts and works as before. A swap of the configuration in code now has an effect at once, not after a restart.

**No change**
- The file format, the load and the validation of `factory.yaml`, the dashboard, and the API. Runners, Temporal settings, the listen address, the data folder, and the login providers stay as they were read at the start.

**Risks and assumptions**
- The agents (Claude Code, Copilot CLI) and the secret masking in logs keep their start values. The later stories of the epic change them.
- A running task still sees a GitHub-writes change at its next write. The story "task-fixed-settings" fixes this value per task.
- The activities get the configuration through a property that reads the shared object each time, so the many call sites do not change.

## Goal

Prepare the factory for a configuration change with no restart. After this story, a call of `ConfigHolder.replace()` has an effect on each part that reads a key that applies with no restart.

## Current behavior

- `main.ts` calls `loadConfig()` one time and gives the same `Config` object to `createActivities`, `Poller`, `RepoChecker`, and `startHttpServer`.
- `GitHubClient` gets `config.github.write` as a boolean in the constructor (`readonly write`).
- `Poller.start()` and `RepoChecker.start()` start `setInterval` with the interval of the start config. Nothing can change it.
- `buildHttpApp` destructures `config` one time and uses it in all handlers.
- `store.syncRepositories()` runs only at the start. It inserts, updates, and deletes repository rows.

## Required behavior

- A single `ConfigHolder` keeps the current `Config`. Each consumer reads `holder.current()` at each operation.
- `replace(next)` swaps the config in one assignment, then calls the listeners in the sequence of registration.
- The poll and check timers restart when their interval changes.
- After a swap, the repository rows match the new config, and only new or changed repositories get the checks again.

## Requirements

- R1. `ConfigHolder` (in `apps/factory/src/config-holder.ts`) has `constructor(initial: Config)`, `current(): Config`, `replace(next: Config): Promise<void>`, and `onReplace(listener: (next: Config, prev: Config) => void | Promise<void>): () => void`. The returned function removes the listener.
- R2. `replace()` sets the current config before it calls a listener. In a listener, `current()` gives `next`.
- R3. `replace()` calls each listener in the sequence of registration and awaits it. An error (a throw or a rejected promise) in a listener is logged with `log('config', ...)` and does not stop the next listeners. `replace()` does not reject because of a listener error.
- R4. `main.ts` makes one holder from `loadConfig()` and gives it to `Poller`, `RepoChecker`, `startHttpServer`, and `GitHubClient`. `createActivities` gets a `Deps` object whose `config` property is a getter that returns `holder.current()`.
- R5. `Poller` reads `holder.current()` one time at the start of each `pollAll()` and in `publishStatus` calls. It keeps no field with a `Config` or a part of it.
- R6. `RepoChecker` reads `holder.current()` one time at the start of each check run. It keeps no field with a `Config` or a part of it.
- R7. After `start()`, when `replace()` changes `pollIntervalSeconds`, `Poller` clears its timer and starts a new one with the new interval. The same for `RepoChecker` and `checkIntervalSeconds`. With the same interval, the timer does not change. Before `start()` and after `stop()`, a `replace()` starts no timer. `stop()` removes the listener.
- R8. `RepoChecker` has `checkRepos(repos: string[]): Promise<void>`. It checks only the repositories of the current config with these names. If a check run is in progress, it waits for its end first.
- R9. `GitHubClient` reads the write setting at each request. Its constructor accepts `write: boolean | (() => boolean)`, and `write` becomes a getter. `main.ts` gives `() => holder.current().github.write`. After `replace()` with `github.write: false`, a write throws "GitHub writes are off"; after `true`, it is sent.
- R10. `buildHttpApp` reads `holder.current()` in each request handler. The values that apply only after a restart (`authProviders` and `setupAuth`, `dashboardDir`, `databaseUrl`, `listenHost`, `listenPort`) are read one time at the start.
- R11. `main.ts` registers a listener. It compares the repository entries of `prev` and `next` by `repo` with `isDeepStrictEqual` (`node:util`). It calls `store.syncRepositories()` with the new list (same mapping as at the start), logs the added and the removed repositories, logs the missing token warning for new repositories, and calls `checker.checkRepos()` with the new and changed repositories. With no new or changed repositories, it calls no check.
- R12. Runners, Temporal settings, the listen address, the data folder, the database URL, the agents, and the `Redactor` keep their start values.
- R13. `docs/DECISIONS.md`, section "Factory configuration", tells that the parts read the configuration from `ConfigHolder` at each operation, and which values stay as read at the start.
- R14. `pnpm build`, `pnpm lint`, and all tests pass. The factory starts and works as before.

## Design

```mermaid
flowchart LR
  L[loadConfig] --> H[ConfigHolder]
  H -->|current| A[activities via Deps getter]
  H -->|current| P[Poller]
  H -->|current| C[RepoChecker]
  H -->|current| S[HTTP server]
  H -->|current github.write| G[GitHubClient]
  H -->|onReplace| P
  H -->|onReplace| C
  H -->|onReplace| M[main: syncRepositories, checkRepos, log]
```

- `ConfigHolder` keeps `private value: Config` and `private listeners: Listener[]`. `replace()` does `const prev = this.value; this.value = next;`, then loops on a copy of the list.
- Activities: all activity functions read `deps.config` inside the function body (`const { config } = deps` at call time), so a getter in `main.ts` is enough: `{ get config() { return holder.current(); }, store, ... }`. The type `Deps.config: Config` stays. Tests that give a plain `Config` keep working.
- `Poller` constructor: `(holder: ConfigHolder, store, github, temporal)`. `RepoCheckerDeps.config` becomes `holder: ConfigHolder`. In `start()`, each one registers its `onReplace` listener and keeps the remove function.
- `ServerDeps.config` becomes `holder: ConfigHolder`. `startHttpServer` reads `listenHost`, `listenPort`, `publicUrl` for the log, and `databaseUrl` from `holder.current()` one time.
- `taskUrl()` and `repoOf()` in `temporal/deps.ts` keep the `Config` parameter. The callers give `deps.config`.
- The tests change their constructors to `new ConfigHolder(config)`.

## Tests

- `test/config-holder.test.ts`: `current()` gives the initial config; after `replace()` it gives the new one; a listener gets `(next, prev)` and sees `current() === next`; listeners run in sequence; an async listener is awaited; a throwing and a rejecting listener do not stop the next listener, and `replace()` resolves; the remove function stops the calls.
- `test/poller.test.ts`: with fake timers, after `start()` and `replace()` with a new `pollIntervalSeconds`, the next poll comes at the new interval, not at the old one. A `replace()` with a new repository makes the next `pollAll()` read the new repository. After `stop()`, `replace()` starts no timer.
- `test/repo-checker.test.ts`: the same timer test for `checkIntervalSeconds`. `checkRepos(['a/x'])` checks only `a/x`.
- A test of the `main.ts` listener: move it to an exported function (for example `onRepositoriesReplaced` in `config-holder.ts` or a small module) that takes the store, the checker, and `(next, prev)`. Test: an added repository and a changed label call `syncRepositories()` with the new list and `checkRepos()` with only these two names; an unchanged config calls no check.
- `test/github.test.ts`: a `GitHubClient` with `() => holder.current().github.write` refuses a write after `replace()` with `github.write: false` and sends it after `true`.

## Out of scope

- The parse and the validation of a new text, the API, the file write, the history, and the Settings page (stories "settings-apply", "settings-save", "settings-page").
- The per-task fixed `github.write` and `gitAuthor`, and the agent models and images from the next step (story "task-fixed-settings").
- A reload of the agents, the `Redactor` secret list, the runners, the Temporal connection, the auth providers, and the listen address.
