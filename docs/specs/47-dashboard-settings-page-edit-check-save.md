## Summary

**Problem**
- An admin can change `factory.yaml` (the settings file of the factory) only through SSH or direct API calls. The dashboard has no page for it, so errors, the keys that need a restart, and old versions are not visible.

**Idea**
- The factory already has endpoints to read, check, save, reload, and list old copies of the file. We add a dashboard page that uses them: a text editor with YAML colors and line numbers, a check button, a save that first shows the errors and a diff and then asks for a confirmation, a reload button, and a list of old copies.
- The editor library loads only when a person opens the page, so the other pages do not get slower.

**What the agent will do**
1. Add the settings calls to `apps/dashboard/src/api.ts`, so that the page gets the status and the full answer of a refused save (errors, conflict).
2. Add the page `apps/dashboard/src/views/SettingsView.vue` with the editor, the three buttons, the confirmation with the diff, and the list of old copies.
3. Add the route `/settings` in `router.ts` and a "Settings" menu link in `App.vue` that only admins see.
4. Add the CodeMirror 6 editor with its YAML language to the dashboard, and record the editors that were not selected in `docs/ALTERNATIVES.md`.
5. Add a short part about the page to `README.md`, and a section to `docs/DECISIONS.md`.

**Result**
- Before: a change of the settings needs SSH, and an error shows only at the apply. After: an admin edits, checks, and saves the settings in the browser, sees each error with its key, the keys that need a restart, and a "file changed" message when another person saved first.

**No change**
- The factory API, the apply rules, the history limit, and the access check on the server. The other dashboard pages.

**Risks and assumptions**
- CodeMirror adds approximately 150 to 250 KB to a separate file that loads only on this page.
- A user who is not an admin and opens `/settings` directly sees a short message and the page calls no settings endpoint.
- With no login providers, each user is an admin, so each user sees the page, as on the other admin actions.

## Goal

Give admins a page in the dashboard to edit, check, save, reload, and restore `factory.yaml`, with the API of the stories `settings-apply` and `settings-save`.

## Current behavior

- `apps/factory/src/http/settings.ts` has `GET /api/settings`, `POST /api/settings/validate`, `PUT /api/settings`, `POST /api/settings/reload`, `GET /api/settings/history`, `GET /api/settings/history/:name`. Each needs the `admin` right, else `403`.
- `PUT /api/settings` answers `200` with `SettingsSaveDto` when applied, `422` with `SettingsSaveDto` (`applied: false`, `errors`) when refused, `409` with `{ error, hash }` on a hash conflict, `500` with `{ error }` when the write fails. `POST /api/settings/reload` answers `200` or `422` with `SettingsReloadDto`.
- The DTOs are in `packages/shared/src/settings.ts`.
- `apps/dashboard/src/api.ts` `request()` sends a JSON body only for `POST`, and on a status that is not OK it throws an `Error` with only the `error` text. The page cannot read the `errors` of a `422` or know that the status was `409`.
- `MeDto.admin` exists. `isAdmin(me)` is in `apps/dashboard/src/auth.ts`. `RepositoriesView.vue` uses it.
- The dashboard has no settings page and no editor library. `diff` (9.0.0) is a dependency, `SpecReview.vue` uses `diffLines`. `markdown.ts` loads `mermaid` with a dynamic `import()`.

## Required behavior

- An admin sees "Settings" in the menu. The page loads the file text and its hash into an editor with YAML highlighting and line numbers.
- "Check" shows the errors with their keys, the changed keys, the keys that need a restart, and the variables that are not set.
- "Save and apply" checks the text first. It shows the errors, a line diff with the loaded text, and the restart keys. If there are errors, the save is not possible. After a confirmation, it sends the text and the loaded hash. The page shows the result: changed keys, restart keys, variables not set. On `409`, the page tells that the file changed after the load and offers "Load the new file".
- "Reload from file" calls reload, shows its result, and loads the file text and hash again.
- A list of the saved copies (time and size, newest first). "Open" shows the copy text. "Load into editor" puts it in the editor. The hash stays the hash of the current file, so a save of a copy is a normal save.
- A person who is not an admin does not see the link. On `/settings`, the page shows "Only an admin can change the settings." and calls no settings endpoint.

## Requirements

- R1. `App.vue` shows the menu link "Settings" to `/settings` only when `isAdmin(me)` is true.
- R2. `router.ts` has the route `/settings` with `SettingsView` and `meta.title` "Settings". The route is not public.
- R3. When `isAdmin(me)` is false, `SettingsView` shows a message and sends no request to `/api/settings*`. When `me` is not loaded yet, it shows a load state and sends no request.
- R4. `api.ts` has functions for the six settings endpoints with the types of `packages/shared/src/settings.ts`. `request()` sends a JSON body for each method other than `GET` (the `PUT` needs a body).
- R5. The settings save and reload functions return the answer of `200` and `422` as data (not an exception), and return a separate conflict result with the new hash for `409`. Other errors throw as before, with the `error` text.
- R6. The page has an editor with YAML highlighting and line numbers (CodeMirror 6 with `@codemirror/lang-yaml`). The editor module loads with a dynamic `import()`, so it is not in the main bundle.
- R7. "Check" calls validate with the editor text and shows each error as `key: message` (`(file)` when the key is empty), and the lists `changed`, `restart`, `missingEnv`. An empty result shows "No errors".
- R8. "Save and apply" calls validate first, then shows a confirmation with the errors, a line diff between the loaded text and the editor text (`diffLines` of `diff`), and the restart keys. With errors, the confirm button is disabled. With no change, the page shows "No change" and sends nothing.
- R9. On confirm, the page sends `PUT /api/settings` with the text and the hash of the last load. On `200`, the page keeps the text, takes the new hash, shows the changed keys, the restart keys, and the missing variables, and loads the history again. On `422`, it shows the errors and keeps the editor text.
- R10. On `409`, the page shows "The file changed after you loaded it." and a button "Load the new file". The button loads the file and the hash again. The editor text of the person is lost only after this click.
- R11. "Reload from file" calls reload, shows the result (applied or the errors), and loads the file text and hash again.
- R12. The history list shows each copy with its time and size. "Open" calls `GET /api/settings/history/:name` and shows the text read only. "Load into editor" puts the text in the editor and does not change the loaded hash.
- R13. Each button is disabled while a request runs (`useAsyncAction`). Each error of a request shows with `errorText`.
- R14. The page shows a warning before the person leaves it with a text that is not saved (the router `onBeforeRouteLeave` and `beforeunload`).
- R15. `docs/ALTERNATIVES.md` has a section "Settings page editor" with the editors that were not selected. `docs/DECISIONS.md` has an addition to "Settings page and reload of factory.yaml" about the page and the editor. `README.md` has a short part about the Settings page.
- R16. `pnpm build`, `pnpm lint`, the dashboard typecheck, and the dashboard tests pass.

## Design

### API client (`apps/dashboard/src/api.ts`)

- `request()`: `const send = method !== 'GET'`.
- A new helper `settingsWrite<T>(method, path, body)` uses `fetch` and keeps the `401` handling. It returns `{ kind: 'done', result: T }` for `200` and `422`, `{ kind: 'conflict', hash }` for `409`, and throws `Error(error text)` for other statuses.
- `api.settings()`, `api.validateSettings(text)`, `api.saveSettings(text, hash)`, `api.reloadSettings()`, `api.settingsHistory()`, `api.settingsHistoryFile(name)`.
- A pure function in a new module `apps/dashboard/src/settings.ts` for the logic that the tests can reach: `settingsStatus(status, body)` (maps the status to the result kind), `errorLines(errors)` (`(file)` for an empty key), and `diffRows(old, new)` (the rows of `diffLines` with a kind `add`, `remove`, or `same`).

### Editor

- New dependencies of `apps/dashboard` with exact versions, as the other runtime dependencies: `codemirror` (6.x: `basicSetup` gives line numbers, history, search) and `@codemirror/lang-yaml` (6.x).
- A component `apps/dashboard/src/components/YamlEditor.vue` with `v-model` text. On mount, it loads `codemirror` and `@codemirror/lang-yaml` with `import()`, and makes an `EditorView` in its element. An update listener emits the new text. A change of the model from outside (load, copy) replaces the document. It destroys the view on unmount. A read only mode uses `EditorState.readOnly`, for the view of a history copy.

### Page

```mermaid
flowchart TD
  A[Open /settings] --> B{admin?}
  B -- no --> M[Message, no request]
  B -- yes --> L[Load file text, hash, and history]
  L --> E[Editor]
  E -- Check --> V[validate: show errors, changed, restart, missing]
  E -- Save and apply --> V2[validate + diff + restart keys]
  V2 -- errors --> E
  V2 -- confirm --> P[PUT text + loaded hash]
  P -- 200 --> R[Show result, new hash, reload history]
  P -- 422 --> V
  P -- 409 --> C[File changed: Load the new file]
  C --> L
  E -- Reload from file --> RL[reload, then load file again]
  H[History: Open copy] -- Load into editor --> E
```

- State: `loadedText`, `loadedHash`, `text`, `check` (last result), `confirm` (open or closed), `conflict` (bool), `history`, `openCopy`.
- `dirty = text !== loadedText` drives R14 and the "No change" case.
- The CSS classes go to the `<style scoped>` block of the view, or to `style.css` when another file already uses them (see "Dashboard: shared helpers" in `docs/DECISIONS.md`). The diff rows can reuse the classes of `SpecReview.vue` only if they move to `style.css`.

### Documents

- `docs/ALTERNATIVES.md`, new section "Settings page editor": Monaco Editor (approximately 2 to 5 MB, needs web workers and Vite plugins), a plain `<textarea>` (no highlight, no line numbers), a `<textarea>` with a highlight layer such as Prism or highlight.js (the layer and the text go out of line on long lines and scroll; more own code), Ace (older API, no ES modules as the base).
- `docs/DECISIONS.md`, "Settings page and reload of factory.yaml": the page is `SettingsView.vue`, only for admins; the editor is CodeMirror 6 with a dynamic import; the save shows the diff and the restart keys before the confirmation.

## Tests

In `apps/dashboard/test/` (Vitest, environment `node`):

- `router.test.ts`: mock `SettingsView.vue`; `/settings` resolves with `meta.title` "Settings" and no `meta.public`.
- `api.test.ts` with a mocked `fetch`:
  - `saveSettings` sends `PUT` with a JSON body of `text` and `hash`.
  - `200` and `422` give `{ kind: 'done' }` with the `errors`; `409` gives `{ kind: 'conflict', hash }`; `500` throws with the `error` text; `401` calls the login redirect.
  - `reloadSettings` returns the `422` body with `applied: false`.
- `settings.test.ts`: `errorLines` with a key and an empty key; `diffRows` for an added, removed, and same line; no change gives only `same` rows.
- `auth.test.ts`: `isAdmin` is false for `null` and `admin: false`, true for `admin: true` (if not tested yet).
- `sources.test.ts` stays green (no CSS class in two `.vue` files, no `(e as Error).message`). Add a check that `App.vue` has the Settings link with `v-if="isAdmin(me)"`, and that the `codemirror` import in `YamlEditor.vue` is dynamic (no static `from 'codemirror'`).
- Manual check with the simulated factory (`README.md`): change `pollIntervalSeconds` and a repository label and save; a schema error; a change of `runners` shows the restart key; a save after a save in another tab shows the `409` message; open a copy from the history and load it.

## Out of scope

- Changes of the factory API, the apply rules, the restart keys, the history limit, or the server access check.
- A form with one field for each setting.
- A schema-based autocomplete or a YAML lint in the editor.
- A diff between two history copies.
