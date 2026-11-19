## Summary

**Problem**
- An admin can read, check, and reload `factory.yaml` through the API, but cannot save it: a change still needs SSH, and old versions are lost.

**Idea**
- The save sends the new text and the fingerprint (a SHA-256 hash) of the file that the admin loaded. The factory refuses it when the file changed since then, so a parallel change is not lost.
- The factory keeps a copy of the old file (the last 20), writes a temporary file, and renames it over the old one. Docker Compose mounts the whole folder, because a mount of one file does not see a renamed file.

**What the agent will do**
1. Add the save and the history to the settings service in `apps/factory/src/settings/service.ts`, in the same queue as the reload.
2. Add the save endpoint and two history endpoints, only for admins, in `apps/factory/src/http/settings.ts`, with tests.
3. Mount the folder `config/` in `compose.yaml`, and make the helper scripts find the file there.
4. Tell the move of `factory.yaml` to `config/` in `README.md` and the Hetzner server guide, and record the decisions in `docs/DECISIONS.md`.

**Result**
- Before: a change needs SSH, and the old version is lost. After: an admin saves through the API, the factory applies it with no restart, and the last 20 versions stay in `config/history/`.

**No change**
- The apply rules, the check, the reload, the dashboard page (the next story), and the format of `factory.yaml`.

**Risks and assumptions**
- The container runs as root: the new file gets the owner and the permissions of the old file, so the host user can still edit it.
- An existing installation must move `factory.yaml` to `config/` before the next start, else the factory does not start. The limit of 20 is a fixed constant, not a setting.

## Goal

An admin saves a new `factory.yaml` text through the API. The save is safe against a parallel change, keeps the comments, keeps the last 20 old versions, and applies the text with the rules of the story `settings-apply`.

## Current behavior

- `SettingsService` (`apps/factory/src/settings/service.ts`) has `readFile()` (the text and the SHA-256 of the bytes), `validate()`, `apply(text)`, and `reload()`. `apply()` and `reload()` run one after the other through `serial()`. Nothing writes the file.
- `apps/factory/src/http/settings.ts` has `GET /api/settings`, `POST /api/settings/validate`, and `POST /api/settings/reload`. Each checks `can(user, 'admin', null, config)`, else `403`. A reload with errors gives `422`.
- `compose.yaml` mounts `./factory.yaml:/config/factory.yaml:ro` and sets `FACTORY_CONFIG: /config/factory.yaml`.
- The factory image (`Dockerfile`) has no `USER` line: the process runs as root.
- `.gitignore` ignores `factory.yaml`. `.agents/skills/repo-token/scripts/repo-token.sh` and `infra/caddy_https.sh` read `factory.yaml` in the root of the repository. `infra/hetzner-factory/README.md` copies `factory.yaml` to `~/ai-factory/`.
- `docs/DECISIONS.md` has two sections with the same title "Settings page and reload of factory.yaml".

## Required behavior

- `PUT /api/settings` with `{ text, hash }`, in the queue of `apply()` and `reload()`:
  1. The factory reads the file and computes its hash. If the hash is not equal to `hash`, or the file is missing, the answer is `409` with the current hash. Nothing changes.
  2. The factory checks the text with the rules of `settings-apply`. If there are errors, the answer is `422` with the errors. Nothing changes.
  3. The factory copies the old bytes to `<config folder>/history/factory.<UTC time>.yaml`, for example `factory.20261119T101500Z.yaml`.
  4. It deletes the oldest history files, so that 20 stay.
  5. It writes the text as received to a temporary file in the config folder, gives it the owner and the mode of the old file, and renames it over `factory.yaml`.
  6. It applies the new configuration and answers `200` with `{ applied, errors, changed, restart, missingEnv, hash }`. `hash` is the hash of the new file.
- `GET /api/settings/history`: the list of history files, newest first, with name, time, and size.
- `GET /api/settings/history/:name`: the text of one history file. A name that is not a history file name gives `400`. A valid name with no file gives `404`.
- All these endpoints need the `admin` right, else `403`.
- Docker Compose mounts `./config:/config` with read and write.

```mermaid
sequenceDiagram
  participant A as Admin
  participant H as HTTP route
  participant S as SettingsService queue
  participant F as config folder
  A->>H: PUT /api/settings {text, hash}
  H->>S: save(text, hash)
  S->>F: read factory.yaml, compute hash
  alt hash differs or file missing
    S-->>H: conflict (current hash)
    H-->>A: 409
  else text has errors
    S-->>H: errors
    H-->>A: 422
  else valid
    S->>F: copy old file to history/, delete copies above 20
    S->>F: write temp file, copy owner and mode, rename over factory.yaml
    S->>S: holder.replace(next)
    S-->>H: result with new hash
    H-->>A: 200
  end
```

## Requirements

- R1. `PUT /api/settings` with a `hash` that is not the SHA-256 of the current file bytes gives `409` with `{ error, hash }`, where `hash` is the hash of the current file. The file, the history folder, and `ConfigHolder.current()` do not change.
- R2. `PUT /api/settings` with a text that has errors gives `422` with the body of `SettingsReloadDto` (`applied: false`, `errors` with keys). The file, the history folder, and the configuration do not change.
- R3. A valid save writes the text byte for byte as received (UTF-8). The comments and the key order stay. The answer is `200` with `applied: true`, `changed`, `restart`, `missingEnv`, and `hash`. `hash` is equal to the hash that `GET /api/settings` gives next.
- R4. A valid save applies the new configuration through `ConfigHolder.replace()` with the same rules as `apply()` (kept restart keys, `changed`, `restart`, `missingEnv`).
- R5. Before the write, a valid save copies the old file bytes to `history/factory.<YYYYMMDDTHHMMSSZ>.yaml` in the folder of the config file. The time is the UTC time of the save. The factory makes the `history` folder if it is missing. If the name exists, the factory adds one second until the name is free, so the order of the names is the order of the saves.
- R6. After the copy, only the 20 newest history files stay. The factory deletes only the files whose names match `^factory\.\d{8}T\d{6}Z\.yaml$`. After 21 saves, 20 copies stay, and the copy of the first file is deleted.
- R7. The write is atomic: the factory writes a temporary file in the same folder as `factory.yaml`, then renames it over `factory.yaml`. If a step fails before the rename, the temporary file is deleted, the old file and the configuration stay, and the answer is `500` with an error message. The message contains no values of environment variables.
- R8. The new file gets the owner (uid, gid) and the mode of the old file. If `chown` fails because the process is not root, the save continues.
- R9. The hash check, the copy, the write, and the apply run in the queue of `apply()` and `reload()`. Of two saves at the same time with the same hash, one gets `200` and the other gets `409`.
- R10. A body with no `text`, a `text` above 1,000,000 characters, or a `hash` that is not 64 lowercase hexadecimal characters gives `400`.
- R11. `GET /api/settings/history` gives `[{ name, time, size }]`, newest first. `time` is the ISO 8601 UTC time from the name. `size` is in bytes. Files with other names are not in the list. A missing `history` folder gives `[]`.
- R12. `GET /api/settings/history/:name` gives `{ name, text }` for a name that matches the pattern of R6. Another name (for example `../factory.yaml`, `factory.yaml`, a name with `/` or `%2F`) gives `400` and reads no file. A valid name with no file gives `404`.
- R13. `PUT /api/settings`, `GET /api/settings/history`, and `GET /api/settings/history/:name` give `403` to a user without the `admin` right. With no login providers, each user can use them, as the other settings endpoints.
- R14. `compose.yaml` mounts `./config:/config` (read and write), not one file. `FACTORY_CONFIG` stays `/config/factory.yaml`. `docker compose config` is valid.
- R15. `.gitignore` ignores `config/`. `repo-token.sh` and `infra/caddy_https.sh` read `config/factory.yaml` when it exists, else `factory.yaml` in the root.
- R16. `README.md` tells: the `config/` folder, the move of an existing `factory.yaml` (`mkdir -p config && mv factory.yaml config/`), the `history/` folder and its limit of 20, and that the file keeps its owner after a save. `infra/hetzner-factory/README.md` copies the file to `ai-factory/config/` and tells the move on an existing server.
- R17. `docs/DECISIONS.md`: the two sections "Settings page and reload of factory.yaml" become one section. It records the folder mount and its reason (inode), the atomic write, the hash check and `409`, the owner of the new file, and the history limit. The text of `docs/DECISIONS.md` about the read-only mount of one file, if any, is corrected.
- R18. `pnpm build`, `pnpm lint`, and all tests pass.

## Design

### Shared types (`packages/shared/src/settings.ts`)

- `SettingsSaveDto extends SettingsReloadDto { hash: string }`.
- `SettingsHistoryItemDto { name: string; time: string; size: number }`.
- `SettingsHistoryFileDto { name: string; text: string }`.

### Service (`apps/factory/src/settings/service.ts`)

- New method `save(text, hash): Promise<{ kind: 'conflict'; hash: string | null } | SettingsSaveDto>`, through `serial()`.
- Steps: read the bytes with `readFile`. On `ENOENT`, return a conflict with `hash: null`. Compare the SHA-256 with `hash`. Call `check(text)`. If `next` is null, return the refuse result (`applied: false`). Else copy the old bytes to the history, prune, write the temporary file, `chown` and `chmod` to the values of `stat()` of the old file, `rename`, then `holder.replace(next)` if `changed` is not empty, and log as `applyNow()`.
- Use a shared private function for the steps after the check, so that `applyNow()` and `save()` use the same check and the same log.
- The temporary file: `.factory.yaml.<pid>.<random>.tmp` in `dirname(path)`. Write it with `open` + `writeFile` + `sync`, then `close`. A `finally` deletes it if the rename did not happen.
- History: `const HISTORY_LIMIT = 20` and `const HISTORY_NAME = /^factory\.\d{8}T\d{6}Z\.yaml$/` in the service. Not a setting of `factory.defaults.yaml`: the issue fixes the value. The folder is `join(dirname(path), 'history')`. Write the copy with the flag `wx`, so an existing name is not overwritten (R5).
- `history(): Promise<SettingsHistoryItemDto[]>` and `historyFile(name): Promise<SettingsHistoryFileDto | null>`. `historyFile()` checks the name against `HISTORY_NAME` before it builds a path. The route returns `400` for a bad name, so the check is also in the route.
- Errors of the file system after the check (copy, write, rename) throw. The route gives `500`. The configuration does not change, because `replace()` runs only after the rename.

### HTTP (`apps/factory/src/http/settings.ts`, `bodies.ts`)

- `SettingsSaveBody = z.object({ text: z.string().max(1_000_000), hash: z.string().regex(/^[0-9a-f]{64}$/) })`.
- `PUT /api/settings`: `400` for a bad body, `409` `{ error, hash }` for a conflict, `422` for `applied: false`, else `200`.
- `GET /api/settings/history` and `GET /api/settings/history/:name`, with the same `admin()` check as the other routes.

### Docker Compose and files

- `compose.yaml`: `- ./config:/config` in place of `- ./factory.yaml:/config/factory.yaml:ro`. Add a comment: the folder mount is necessary because the save renames the file, and a mount of one file keeps the old inode.
- The `Dockerfile` does not change. The process runs as root and can write the folder. R8 keeps the host owner.
- If `./config/factory.yaml` is missing, Docker makes an empty folder and the factory stops at the start with the error of `loadConfig()`. `README.md` tells the move.

## Tests

In `apps/factory/test/settings.test.ts` (temporary folder, as the current `setup()`):

- R1: a save with a wrong hash gives a conflict. The file bytes, the history folder, and `holder.current()` do not change. Through the route: `409` with the current hash.
- R2: a save with a schema error gives `applied: false` with the key. The file does not change, `history/` is not made, `replace()` is not called. Through the route: `422`.
- R3, R4: a save of a text with comments (`# keep me`) and a new label. The file bytes are equal to the text. `holder.current()` has the new label. The returned hash is equal to `readFile().hash`.
- R5, R6: 21 saves in a row with fake timers (`vi.setSystemTime`) and the hash of each previous save. 20 files stay in `history/`. The oldest copy (the first text) is gone. A file `notes.txt` in `history/` stays. Two saves in the same second give two names, one second apart.
- R7: a save where the rename fails (a mock of `rename`, or a config path in a folder that cannot be written) gives an error. The old file and the configuration stay. No `.tmp` file stays.
- R8: the mode of the old file (for example `0o640`) is the mode of the new file.
- R9: two saves at the same time with the same hash: one succeeds, one gives a conflict.
- R10: route tests for a missing `text`, a bad `hash`: `400`.
- R11, R12: the list is newest first, with time and size. The text of one copy is returned. `../factory.yaml`, `factory.yaml`, and `..%2Ffactory.yaml` give `400`. A valid name with no file gives `404`. No `history/` folder gives `[]`.

In `apps/factory/test/route-access.test.ts`:

- R13: add `PUT /api/settings`, `GET /api/settings/history`, and `GET /api/settings/history/factory.20261119T101500Z.yaml` to the list of the test "lets only an admin use the settings". Add the methods to `settingsStub`.

Manual checks for R14 to R17: `docker compose config` is valid; read the documents.

## Out of scope

- The dashboard page, the editor, the diff, and the menu link (story `settings-page`).
- A change of the apply rules or of the reload.
- A watch of the file for changes through SSH.
- A history limit as a setting.
- A non-root user in the factory image.
