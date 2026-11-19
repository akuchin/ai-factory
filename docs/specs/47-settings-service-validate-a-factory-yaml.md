## Summary

**Problem**
- A change of `factory.yaml` (the settings file of the factory) has an effect only after a restart. An error in the file is found only at the next start.

**Idea**
- The factory gets one function that checks a settings text with the same steps as at the start, and gives back each error with the place of the error in the file.
- A small settings service uses this function. It tells what changed, puts the new values into the shared configuration object of the running factory, and keeps the old values of the settings that only a restart can change.
- Three admin-only API calls give the file, check a text, and load the file again after a change through SSH.

**What the agent will do**
1. Split the start-up loading in `apps/factory/src/config.ts` into a check of a text that returns all errors with their places, and the old loader that uses it.
2. Add the settings service in `apps/factory/src/settings/`: check, compare with the current settings, keep the restart-only values, apply, and log.
3. Add the three API calls in `apps/factory/src/http/settings.ts` and register them in the HTTP server, with the admin check.
4. Add the answer types to `packages/shared`, and connect the service in `apps/factory/src/main.ts`, so that the log also hides the values of new secret variables.
5. Update `docs/DECISIONS.md` and `docs/ALTERNATIVES.md`.

**Result**
- Before: a change of the file needs a restart, and an error stops the start. After: an admin calls "reload" and the change applies at once, or the admin gets a list of errors and the old settings stay.
- Before: no way to check a text before a change. After: a check tells the errors, the changed settings, the settings that need a restart, and the variables that are not set.

**No change**
- The factory does not write `factory.yaml` here (a later story does this). There is no dashboard page yet. The start of the factory refuses the same files as before.

**Risks and assumptions**
- `publicUrl` (the address of the dashboard) and `simulation` (the speed of the test agent) also need a restart, because the code reads them only at the start.
- A text that sets a real agent while the running factory has no Docker runner is refused, because the new runners apply only after a restart.
- The agents read their model settings at the start until the story "task-fixed-settings" changes this.

## Goal

The factory can check a `factory.yaml` text and apply it with no restart. It reports each error with its key, the keys that changed, the keys that need a restart, and the environment variables that are not set. The read, validate, and reload endpoints give this to an admin. The later stories (save with history, dashboard page) use this service.

## Current behavior

- `loadConfig()` in `apps/factory/src/config.ts` reads `factory.defaults.yaml` and `factory.yaml`, merges them (`merge.ts`), applies `withItemDefaults()`, validates with `FileSchema`, and does checks after the schema (secrets of environments, providers, `tokenEnv`/`app`, `with` lists, `pipelineLimits`, a Docker runner for a real agent, `power`). It throws at the first error after the schema. It reads the path from `FACTORY_CONFIG`.
- `main.ts` calls `loadConfig()` one time and makes a `ConfigHolder` (`config-holder.ts`). Nothing calls `holder.replace()` yet. The listeners already update the poll and check timers (`poller.ts`, `repo-checker.ts`) and the repository rows and checks (`onRepositoriesReplaced()`).
- `Redactor` (`events/log.ts`) gets the values of `config.secretEnvNames` one time at the start.
- These parts use values from the start and do not read the holder: the runners and `RunnerPool` (`runners`), the OIDC login (`authProviders`, `sessionKey`, `publicUrl`), the Temporal client and worker (`temporal`, `temporalAddress`), the HTTP listen address (`listenHost`, `listenPort`), `GitMirror` (`dataDir`), the static files (`dashboardDir`), the database (`databaseUrl`), and `SimulatedAgent` (`simulation.stepSeconds`).
- There is no endpoint for the settings.

## Required behavior

- A text goes through the same steps as at the start. Each error has a key: the path of the value in the file.
- A valid text applies with no restart. The values of the restart keys stay as they are until the next start. The answer and the log tell the changed keys and the restart keys.
- A missing environment variable is a warning, except where `loadConfig()` already refuses it (`clientSecretEnv` of a provider, `FACTORY_SESSION_KEY`, `FACTORY_DATABASE_URL`).
- No answer and no log line contains the value of an environment variable.

## Requirements

- R1. `parseConfigText(text, env, path)` in `config.ts` returns `{ ok: true, config }` or `{ ok: false, errors }`, with `errors: { key: string; message: string }[]`. It does the same steps as `loadConfig()` today, in the same sequence.
- R2. A YAML syntax error, or a text that is not a map, gives one error with the key `""`.
- R3. Each schema issue gives one error. The key is the issue path joined with `.` (for example `repositories.2.label`, `pollIntervalSeconds`). A missing required value gives the message "set this value in factory.yaml", as now. An error in `defaults` has a key that starts with `defaults`.
- R4. When the schema passes, each check after the schema adds its error with the key of the item (see the table in Design) and the checks continue. A text with two broken repositories gets two errors.
- R5. A repository pipeline above `pipelineLimits` gives an error with the key `repositories.<index>.pipeline` and a message that names each key, its value, and its limit.
- R6. `loadConfig()` reads the file and calls `parseConfigText()`. With errors, it throws one `Error` that starts with "The configuration file <path> is not correct:" and has one line for each error, as `<key>: <message>` (only `<message>` when the key is empty). The existing tests of `config.test.ts` pass with no change of the expected texts, other than the new line format, if a test compares the full text.
- R7. `SettingsService.validate(text)` returns `{ errors, changed, restart, missingEnv }` and changes nothing.
- R8. `changed` lists the top-level keys whose value in the new configuration differs from `holder.current()`, with a deep comparison. For `repositories`, it lists one entry for each added, removed, or changed repository, as `repositories.<owner/name>`, and not the key `repositories` itself. A change of `defaults` shows as a change of the items that it changes. The derived fields (`secretEnvNames`, the fields from the environment) are not compared.
- R9. `restart` lists the keys of `changed` that are restart keys: `runners`, `authProviders`, `temporal`, `publicUrl`, `simulation`. Other keys apply with no restart.
- R10. `missingEnv` lists, sorted and with no duplicates, each variable name that the new text uses and that is not set or empty in the environment: `tokenEnv` of a repository and of a `with` entry, `appIdEnv` and `privateKeyEnv` of each App in `github.apps`, and the `env` of each secret. It contains names only.
- R11. `SettingsService.apply(text)` with errors returns them with `applied: false` and does not call `holder.replace()`.
- R12. With no errors, `apply()` builds the next configuration: the new values, but these fields keep the values of `holder.current()`: `runners`, `authProviders`, `temporal`, `publicUrl`, `simulation`, `sessionKey`, `databaseUrl`, `temporalAddress`, `listenHost`, `listenPort`, `dataDir`, `dashboardDir`. `secretEnvNames` is the union of the old and the new list.
- R13. If the next configuration uses an agent other than `simulated` (the factory or a repository) and its kept `runners` has no runner of the type `docker`, `apply()` returns an error with the key `agent` (or `repositories.<index>.agent`) that tells to restart the factory to add the runner. `validate()` reports the same error.
- R14. With no errors and a non-empty `changed`, `apply()` calls `holder.replace(next)` and returns `applied: true`. With an empty `changed`, it does not call `replace()` and returns `applied: true`.
- R15. `apply()` logs, with the source `settings`, the changed keys and the restart keys. With errors, it logs the count of errors and their keys.
- R16. Calls of `apply()` and `reload()` run one after the other, never at the same time.
- R17. `SettingsService.reload()` reads the file at the path of `FACTORY_CONFIG` (default `factory.yaml`, as `loadConfig()`) and calls `apply()` with its text. A file that cannot be read gives an error with the key `""`.
- R18. `main.ts` makes the `SettingsService` and gives it to the HTTP server. A holder listener adds the values of the new `secretEnvNames` to the `Redactor`.
- R19. `GET /api/settings` returns `200` with `{ text, hash }`: the text of the file and the SHA-256 of its bytes in lowercase hexadecimal.
- R20. `POST /api/settings/validate` with the body `{ text }` returns `200` with `{ errors, changed, restart, missingEnv }`. A wrong body (no string, or a text longer than 1 000 000 characters) gives `400`, as the other endpoints.
- R21. `POST /api/settings/reload` returns `200` with `{ applied: true, errors: [], changed, restart, missingEnv }`. With errors, it returns `422` with `applied: false`, and the configuration does not change.
- R22. Each of the three endpoints returns `403` when `can(user, 'admin', null, holder.current())` is false. In the mode with no login providers, each user passes.
- R23. The types `SettingsFileDto`, `SettingsError`, `SettingsCheckDto`, and `SettingsReloadDto` are in `packages/shared` and exported from its index. The server and the tests use them.
- R24. `docs/DECISIONS.md` and `docs/ALTERNATIVES.md` are updated as in Design.

## Design

### `config.ts`

- Move the body of `loadConfig()` to `parseConfigText(text, env = process.env, path = '<text>')`. The YAML of `factory.defaults.yaml` is read as now (`readYaml(DEFAULTS_PATH)`). The text goes through `parse()` of `yaml` in a try/catch (R2).
- `withItemDefaults()` returns errors in place of a throw. Its schema issues get keys with the prefix `defaults.`.
- In the checks after the schema, replace `throw bad(...)` with `errors.push({ key, message })` and `continue` to the next item. `resolveAuth()` returns the auth or adds an error. At the end, if `errors` is not empty, return them. The message texts stay as they are, so the start log does not change.
- `parseConfigText()` keeps the checks of the environment of `loadConfig()` (provider secret, `FACTORY_SESSION_KEY`, `FACTORY_DATABASE_URL`) with the key `authProviders.<index>.clientSecretEnv`, `authProviders`, and `""`.
- Export a function `missingEnvNames(config, env)` for R10, and the constant `RESTART_KEYS` for R9 and R12. They are not settings: they are facts of the code, so they stay in the code.

Keys of the checks after the schema:

| Check | Key |
| --- | --- |
| Unknown secret, duplicate file path, reserved variable of an environment | `environments.<name>` |
| Two providers with one id | `authProviders` |
| Provider variable not set | `authProviders.<index>.clientSecretEnv` |
| `FACTORY_SESSION_KEY` not correct | `authProviders` |
| Unknown environment of a repository | `repositories.<index>.environment` |
| `tokenEnv` and `app`, no access, unknown App | `repositories.<index>` or `repositories.<index>.with.<j>` |
| `with` list: own repository, duplicate repo, duplicate or bad folder | `repositories.<index>.with` |
| Pipeline error or above `pipelineLimits` | `repositories.<index>.pipeline` |
| One repository in two places | `repositories.<index>` |
| A real agent and no Docker runner | `agent` or `repositories.<index>.agent` |
| `power` on a runner that is not `docker` | `runners.<index>.power` |
| `FACTORY_DATABASE_URL` not set | `""` |

### `apps/factory/src/settings/service.ts`

```ts
export class SettingsService {
  constructor(deps: { holder: ConfigHolder; path: string; env?: NodeJS.ProcessEnv }) {}
  readFile(): Promise<SettingsFileDto>;
  validate(text: string): SettingsCheckDto;
  apply(text: string): Promise<SettingsReloadDto>;
  reload(): Promise<SettingsReloadDto>;
}
```

- `validate()` calls `parseConfigText()`, builds the next configuration (R12), runs the Docker runner check on it (R13), and computes `changed`, `restart`, and `missingEnv`. The keys of `changed` come from the keys of `FileSchema` except `defaults` (it is not in `Config`), plus the repository entries.
- `apply()` and `reload()` run on a promise chain (R16). `holder.replace()` waits for its listeners, so the answer of a reload comes after the repository rows are synced and the checks of the new or changed repositories end.
- `missingEnv` is only for the answer. The log line tells the names, not the values.

```mermaid
sequenceDiagram
  participant A as Admin
  participant H as http/settings.ts
  participant S as SettingsService
  participant C as parseConfigText
  participant Hd as ConfigHolder
  A->>H: POST /api/settings/reload
  H->>H: can(user, admin)
  H->>S: reload()
  S->>C: text of factory.yaml
  C-->>S: config or errors
  alt errors
    S-->>H: applied false, errors
    H-->>A: 422
  else valid
    S->>S: keep restart keys, compare with current
    S->>Hd: replace(next)
    Hd->>Hd: listeners: timers, repositories, redactor
    S-->>H: applied true, changed, restart, missingEnv
    H-->>A: 200
  end
```

### `apps/factory/src/http/settings.ts`

- `registerSettingsRoutes(app, { holder, settings, requestUser })`, called in `buildHttpApp()`. `ServerDeps` gets `settings: SettingsService`. The test setup in `http.test.ts` makes one with a temporary file.
- The body schema `SettingsTextBody = z.object({ text: z.string().max(1_000_000) })` goes to `http/bodies.ts`, with the same `400` answer as the other bodies.
- The admin check runs before the body check and before the file read.

### `packages/shared/src/settings.ts`

```ts
export interface SettingsError { key: string; message: string }
export interface SettingsFileDto { text: string; hash: string }
export interface SettingsCheckDto { errors: SettingsError[]; changed: string[]; restart: string[]; missingEnv: string[] }
export interface SettingsReloadDto extends SettingsCheckDto { applied: boolean }
```

### `main.ts`

- `new SettingsService({ holder, path: resolve(process.env.FACTORY_CONFIG ?? 'factory.yaml') })`, given to `startHttpServer()`.
- `holder.onReplace((next) => redactor.add(next.secretEnvNames.map((n) => process.env[n]).filter(...)))`, removed at the stop with the other listeners.

### Documents

- `docs/DECISIONS.md`: a new section "Settings page and reload of factory.yaml": `ConfigHolder` and `parseConfigText()`, the keys that apply with no restart, the restart keys and why (the runners, the login, Temporal, the listen address, the data folder, the database, `publicUrl`, `simulation` are made one time at the start), the error keys, the Docker runner check against the current runners, a new environment variable needs a restart of Docker Compose because a process cannot get new variables, the answers never contain values of variables, the admin right. In "Factory configuration", replace "The dashboard has no form for these settings." with: the dashboard has a page for the text of `factory.yaml` (see the new section).
- `docs/ALTERNATIVES.md`: the configuration in the database with versions (a second source of truth next to the file, and the Hetzner server has the file); a watch of the file with `fs.watch` (an editor writes a file in more than one step, so the factory could load a half file, and a bind mount of one file does not send events after a rename); a form with one field for each setting (many nested lists and maps, and each new setting needs a change of the form); only a reload command (`SIGHUP` or an endpoint) with no page (no check before the apply and no view of the errors for the operator). Add each one to the "Summary" table of the file, as for the other entries.

## Tests

- `config.test.ts`:
  - A YAML syntax error gives one error with the key `""` (R2).
  - A wrong type at `repositories.0.label` and a missing `publicUrl` give errors with these keys; the missing value has "set this value in factory.yaml" (R3).
  - Two repositories with unknown environments give two errors with `repositories.0.environment` and `repositories.1.environment` (R4).
  - A repository pipeline above `pipelineLimits` gives an error at `repositories.<i>.pipeline` (R5).
  - `loadConfig()` still throws for the same files, with the prefix and one line per error (R6).
- `test/settings.test.ts` (new), with a `ConfigHolder` made from a valid text and a fake environment:
  - A text with a schema error, a missing required value, or a value above `pipelineLimits`: `apply()` returns the errors with keys, `applied: false`, and `holder.current()` is the same object (R11).
  - A change of `pollIntervalSeconds` and of a repository label: `changed` is `['pollIntervalSeconds', 'repositories.<owner/name>']`, `restart` is empty, `holder.current()` has the new values, and the log has the changed keys (R8, R14, R15).
  - A change of `runners` and of `authProviders`: both are in `changed` and `restart`; `holder.current().runners` and `.authProviders` keep the old values (R9, R12).
  - A new repository with a `tokenEnv` that is not set: `missingEnv` has the name, and no part of the answer or the log contains the value of any variable of the fake environment (R10).
  - A text with no change: `applied: true`, `changed` empty, no call of the listeners (R14).
  - A text that sets `agent: claude-code` and adds a Docker runner, with only simulated runners now: an error at `agent` (R13).
  - Two `apply()` calls at the same time run one after the other (R16).
  - `reload()` applies a changed file, and a broken file keeps the old configuration (R17).
- `http.test.ts` (or `route-access.test.ts`):
  - `GET /api/settings` returns the text and its SHA-256 (R19).
  - `POST /api/settings/validate` returns the check and does not change the holder; a body with no text gives `400` (R20).
  - `POST /api/settings/reload` returns `200` with a changed file and `422` with a broken file; the configuration stays (R21).
  - A user without the `admin` right gets `403` from each of the three endpoints; in the mode with no login, the user gets `200` (R22).
- `pnpm build`, `pnpm lint`, and all tests pass.

## Out of scope

- The save of the file (`PUT /api/settings`), the hash check with `409`, the history copies, and the `config/` mount in Docker Compose: story "settings-save".
- The dashboard page and the menu link: story "settings-page".
- A task keeps `github.write` and `gitAuthor` of its start, and the agents read `claude.models`, `copilot.models`, and the images at each step: story "task-fixed-settings".
- The apply of the restart keys with no restart.
- `README.md`: the later stories describe the page and the folder.
