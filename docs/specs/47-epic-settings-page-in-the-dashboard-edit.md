## Summary

Problem: a change of `factory.yaml` needs a restart of the factory. `main.ts` loads the configuration one time and gives the same object to the activities, `Poller`, `RepoChecker`, the HTTP server, and `GitHubClient`. An error in the file is found only at the next start, and there is no history.

Solution: a `ConfigHolder` keeps the current configuration, and each part reads it at each operation. A settings service validates a new text with the same steps as at the start, applies the keys that can change with no restart, and tells which keys need a restart. The API and a dashboard "Settings" page let an admin check, save, and reload the file. Each save keeps a copy in `config/history/`.

Order of the stories:
1. `config-holder`: the holder, and all parts read from it. Timers and repository sync follow a replace. No visible change.
2. `task-fixed-settings` and `settings-apply` run at the same time after story 1. The first fixes `github.write` and `gitAuthor` at the start of a task. The second adds validation, apply rules, and the read, validate, and reload endpoints.
3. `settings-save`: the save with the hash check, the history, and the `config/` folder in Docker Compose.
4. `settings-page`: the dashboard view.

```mermaid
graph TD
  A[config-holder] --> B[task-fixed-settings]
  A --> C[settings-apply]
  C --> D[settings-save]
  D --> E[settings-page]
```

## Story `config-holder`: ConfigHolder: all parts of the factory read the current configuration at each operation

Depends on: nothing.

Part of the epic "Settings page in the dashboard" (#47). This story changes no visible behavior. It prepares the factory for a configuration change with no restart.

## Changes
- Add `apps/factory/src/config-holder.ts` with the class `ConfigHolder`:
  - `current(): Config` gives the current configuration.
  - `replace(next: Config)` changes it in one step (one assignment, so a reader sees the old or the new object, never a mix).
  - `onReplace(listener: (next, prev) => void | Promise<void>)` lets the other parts react to a change. An error in a listener is logged and does not stop the other listeners.
- `main.ts` makes one holder from `loadConfig()` and gives the holder (not the `Config` object) to `createActivities` (`temporal/deps.ts`: `Deps.config` becomes a holder or a getter), `Poller`, `RepoChecker`, `startHttpServer`, and `GitHubClient`.
- Each of them reads `holder.current()` at each operation. Do not keep a copy of a value (for example `config.repositories` or `config.github.write`) in a field at the start. `GitHubClient` reads `github.write` from the holder at each write.
- `Poller` and `RepoChecker`: on `onReplace`, if `pollIntervalSeconds` or `checkIntervalSeconds` changed, clear the timer and start it again with the new interval.
- `main.ts`: on `onReplace`, call `store.syncRepositories()` with the new repositories, and run the repository checks for the repositories that are new or changed (compare the repository entry of the old and the new config). Log the repositories that were added and removed.
- Values that apply only after a restart (runners, Temporal settings, listen host and port, data folder, auth providers) can stay as they are read at the start.
- Add a short note to the section "Factory configuration" in `docs/DECISIONS.md`: the parts read the configuration from `ConfigHolder`.

## Out of scope
The parse of a new text, the API, the file write, and the page are in the next stories.

### Acceptance criteria
- `ConfigHolder` has unit tests: `current()`, `replace()`, the listeners, and a listener that throws.
- A test shows that `Poller` and `RepoChecker` restart their timers with the new interval after `replace()`.
- A test shows that a `replace()` with an added repository calls `syncRepositories()` and the check of only the new or changed repositories.
- `GitHubClient` refuses a write after `replace()` sets `github.write: false`, and allows it after `true` (test).
- No consumer keeps a reference to the start `Config` for a key that applies with no restart.
- `pnpm build`, `pnpm lint`, and all tests pass; the factory starts and works as before.

## Story `task-fixed-settings`: A task keeps github.write and gitAuthor of its start; agent models and images apply from the next step

Depends on: config-holder.

Part of the epic "Settings page in the dashboard" (#47). Needs `ConfigHolder` from the story `config-holder`.

## Rule
`github.write` and `gitAuthor` (the factory value and `repositories[].gitAuthor`) are fixed for a task at its start. A change applies only to new tasks. Reason: a task must not push half of its work to GitHub and keep the other half in the factory, or change the commit author in the middle of a branch.

`claude.models`, `copilot.models`, and the images of `environments` apply from the next agent step of a running task. The merged pipeline of a running task stays as before.

## Changes
- At the start of a task, save the effective `github.write` and Git author in the task row (new columns in a migration in `db/migrations.ts`, for example `github_write` and `git_author`), or return them from the first activity so that the workflow keeps them. The values must come from an activity result or the task row, so a replay of the workflow gives the same result. Old tasks with no saved values use the current configuration (document this in the migration or the code).
- All places that now read `github.write` or `repo.gitAuthor ?? config.gitAuthor` for a task (`temporal/status.ts`, `temporal/pull-request.ts`, `temporal/epic.ts`, `temporal/task.ts`, `temporal/agent-input.ts`) use the saved values of the task.
- `GitHubClient` writes for a task use the saved `github.write` of the task: for example a parameter or a per-task view of the client. A write that is not for a task (the poller labels) uses `holder.current()`.
- The agent input (`temporal/agent-input.ts`) reads `claude.models`, `copilot.models`, and the environment images from `holder.current()` at each step. Check that the agents (`ClaudeCodeAgent`, `CopilotCliAgent` in `main.ts`) do not keep the start values; give them the holder if they do.
- `docs/DECISIONS.md`: add the rule and its reason to the section "Settings page and reload of factory.yaml" (make the section if it is not there yet; the story `settings-apply` adds other parts of it).

### Acceptance criteria
- A test: a task starts with `github.write: true`; after `replace()` with `false`, the task still pushes and updates GitHub; a new task does not.
- A test: a task starts with one `gitAuthor`; after a change, its next commit has the old author; a new task has the new author.
- A test: after a change of `claude.models`, the next agent step of a running task gets the new models.
- The replay of a workflow gives the same result after a configuration change (the values come from the task row or an activity result).
- Old tasks with no saved values still work.
- `pnpm build`, `pnpm lint`, and all tests pass.

## Story `settings-apply`: Settings service: validate a factory.yaml text, apply it with no restart, and the read, validate, and reload endpoints

Depends on: config-holder.

Part of the epic "Settings page in the dashboard" (#47). Needs `ConfigHolder` from the story `config-holder`.

## Changes
- Split `loadConfig()` in `config.ts`: a function `parseConfigText(text, env)` does the same steps as at the start (the merge over `factory.defaults.yaml` with `merge.ts`, the schema, the checks after the schema, and `pipelineLimits`). It returns the `Config`, or a list of errors `{ key: string, message: string }`, where `key` is the path of the value (for example `repositories.2.label`). `loadConfig()` reads the file and uses it, and still throws at the start.
- Add `apps/factory/src/settings/` with a service that:
  - validates a text and returns: the errors, the top-level keys (and repository entries) that changed against the current file, the keys that need a restart, and the environment variables that the text names but that are not set (`tokenEnv`, `clientSecretEnv`, secrets with the source `env`, App key variables). It never returns the values of variables.
  - applies a valid text: keys that apply with no restart are `pipeline`, `pipelineLimits`, `repositories`, `agent`, `claude`, `copilot`, `github.write`, `gitAuthor`, `admins`, `environments`, `secrets`, `defaults`, `pollIntervalSeconds`, `checkIntervalSeconds`. Keys that need a restart are `runners`, `authProviders`, the Temporal settings, the listen host and port, and the data folder: the new config keeps the old values of these keys until the restart. Then call `holder.replace()`.
  - logs the keys that changed and the keys that need a restart.
  - A missing environment variable is a warning, not an error, except where `loadConfig()` already refuses it.
- Endpoints in `http/` (a new file, for example `http/settings.ts`, registered in `server.ts`):
  - `GET /api/settings`: the text of the file and its SHA-256 hash.
  - `POST /api/settings/validate`: body `{ text }`. The answer is `{ errors, changed, restart, missingEnv }`. It writes nothing.
  - `POST /api/settings/reload`: reads the file again and applies it with the same rules (for a change through SSH). With an error, the old configuration stays and the answer has the errors.
  - All endpoints need `can(user, 'admin', null, config)` from `http/access.ts`, else `403`. With no login providers, each user is an admin.
- Add a shared DTO type for the answers to `packages/shared` if the dashboard types are there.
- `docs/DECISIONS.md`: add the section "Settings page and reload of factory.yaml" (holder, apply rules, restart keys, environment variables need a restart of Docker Compose) and change "Factory configuration": the dashboard has a page for `factory.yaml`.
- `docs/ALTERNATIVES.md`: the configuration in the database with versions; a watch of the file (`fs.watch`); a form with a field for each setting; only a reload command (`SIGHUP` or an endpoint) with no page. Each with the reason why it was not selected.

### Acceptance criteria
- A text with a schema error, a missing required value, or a value above `pipelineLimits` gets errors with the key of each error; the configuration does not change (tests).
- A change of `pollIntervalSeconds` and of a repository label applies with no restart; the log tells the changed keys (test).
- A change of `runners` or `authProviders` is reported as a restart key, and `current()` keeps the old values (test).
- A text that names a variable that is not set gets a warning with the variable name, never a value (test).
- `POST /api/settings/reload` applies a changed file; a broken file keeps the old configuration (test).
- A user without the `admin` right gets `403` from each endpoint (test).
- `docs/DECISIONS.md` and `docs/ALTERNATIVES.md` are updated.
- `pnpm build`, `pnpm lint`, and all tests pass.

## Story `settings-save`: Save factory.yaml from the API with a hash check and a history, and mount the config folder in Docker Compose

Depends on: settings-apply.

Part of the epic "Settings page in the dashboard" (#47). Needs the settings service and endpoints from the story `settings-apply`.

## Changes
- `PUT /api/settings`: body `{ text, hash }`, where `hash` is the SHA-256 that `GET /api/settings` gave. If the hash of the file now is different (a change through SSH or in another tab), the answer is `409` and nothing changes. If the text has errors, the answer has them and nothing changes. Else:
  1. copy the old file to `<config folder>/history/factory.<UTC time>.yaml` (a time format that sorts and is safe in a file name, for example `20261119T101500Z`),
  2. delete the oldest copies so that only the last 20 stay,
  3. write the new text to a temporary file in the same folder and rename it over `factory.yaml`,
  4. apply it with the rules of `settings-apply`, and return `{ changed, restart, missingEnv, hash }`.
  The text is written as the admin sent it, so the comments in the file stay.
  Two saves at the same time must not both pass the hash check (use one lock in the process).
- `GET /api/settings/history`: the list of the copies (name, time, size), newest first. `GET /api/settings/history/:name`: the text of one copy. Refuse a name that is not a history file name (no path traversal).
- All endpoints need the `admin` right, else `403`.
- `compose.yaml`: mount a folder, not one file: `./config:/config` (read and write), `FACTORY_CONFIG: /config/factory.yaml`. Reason: the rename makes a new inode, and a bind mount of one file keeps the old inode, so the host and the container would see different files.
- The factory user in the container must be able to write the folder (check the Dockerfile of the factory and the user ID).
- `README.md`: the `config/` folder, how to move an existing `factory.yaml` to `config/` (also on the Hetzner server), and the history.
- `docs/DECISIONS.md`: add the folder mount, the atomic write, the hash check, and the history limit to the section "Settings page and reload of factory.yaml".

### Acceptance criteria
- A save with an old hash gets `409` and the file does not change (test).
- A valid save writes the file, applies it, and puts the old file in `history/`; after 21 saves only 20 copies stay (test).
- A save with errors changes neither the file nor the configuration (test).
- The comments in the text stay in the file after a save (test).
- The history endpoints list and return the copies and refuse a bad name (test).
- A user without the `admin` right gets `403` from `PUT /api/settings` and the history endpoints (test).
- `docker compose config` is valid with the `./config:/config` mount; `README.md` tells how to move the file.
- `pnpm build`, `pnpm lint`, and all tests pass.

## Story `settings-page`: Dashboard Settings page: edit, check, save, reload, and the history of factory.yaml

Depends on: settings-save.

Part of the epic "Settings page in the dashboard" (#47). Needs the API from the stories `settings-apply` and `settings-save`: `GET /api/settings`, `POST /api/settings/validate`, `PUT /api/settings`, `POST /api/settings/reload`, `GET /api/settings/history`, `GET /api/settings/history/:name`.

## Changes
- A new view `apps/dashboard/src/views/SettingsView.vue`, a route `/settings` in `router.ts`, and a link "Settings" in the menu of `App.vue`, only for admins (use the admin flag that the dashboard already has for the current user; if there is none, add it to the user answer of the API).
- A text editor with YAML highlighting and line numbers. The dashboard has no editor library now. Select a small one (for example CodeMirror 6 with the YAML language) and record the editors that were not selected in `docs/ALTERNATIVES.md`.
- The buttons:
  - "Check": calls validate and shows each error with its key, the keys that need a restart, and the variables that are not set.
  - "Save and apply": first shows the errors, a diff with the current file (the `diff` package is already a dependency), and the keys that need a restart; after a confirmation, it sends the text and the loaded hash. On `409`, it tells that the file changed and offers to load the new file.
  - "Reload from file": calls reload and loads the file text again.
- A list of the saved copies. A person can open a copy and load it into the editor. The save of a copy is a normal save.
- `README.md`: a short part about the Settings page.

### Acceptance criteria
- An admin sees the "Settings" link; a user without the `admin` right does not see it and the route shows no settings.
- An admin changes `pollIntervalSeconds` and the label of a repository and saves; the page shows the changed keys.
- A text with errors shows each error with its key and the save does not happen.
- A change of `runners` shows that it needs a restart.
- A save after a change in another tab shows the `409` message.
- The history list opens a copy and loads it into the editor.
- `pnpm build`, `pnpm lint`, and the dashboard tests pass.
