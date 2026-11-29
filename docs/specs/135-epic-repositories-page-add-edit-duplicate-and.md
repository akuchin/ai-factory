## Summary

Today an admin must edit the full text of `factory.yaml` to add, change, or remove a repository, and must write `.ai-factory/` by hand.
The solution: the Repositories page edits `factory.yaml` through the same path as the Settings page (preview with `parseDocument()`, diff, `PUT /api/settings` with the hash, a copy in `history/`).
New admin-only endpoints list the App installation repositories, check a candidate, create the label, export and import items, and open a bootstrap PR for `.ai-factory/`.
The YAML editor gets a JSON Schema of `factory.yaml` for autocompletion and line errors.

Order of the stories:
1. `repo-edit-api`, `bootstrap-pr`, and `yaml-json-schema` run at the same time. They touch different parts (settings API, bootstrap and templates, YAML editor).
2. `repo-page-ui` builds the dialogs on the Repositories page with the endpoints of the first two stories.

The UI is a separate story because the server part with its access tests is already the work of one full code run.

```mermaid
graph TD
  repo-edit-api[repo-edit-api: settings API] --> repo-page-ui[repo-page-ui: Repositories page]
  bootstrap-pr[bootstrap-pr: bootstrap PR] --> repo-page-ui
  yaml-json-schema[yaml-json-schema: JSON Schema in editor]
```

## Story `repo-edit-api`: Server API to edit the repositories of factory.yaml: preview, installation list, candidate checks, label, export, import states

Depends on: none. Areas: apps/factory/src/settings, apps/factory/src/http/settings.ts.

Add the server part of the Repositories page edits (see the epic issue, sections "Access: only an admin", "One path for each change", "Add repository" steps 1-2, "Actions on a repository card", "Export and import"). No dashboard changes in this story.

Endpoints (all admin only, `403` for other users, also for `access.approvers`/`access.viewers` of the same repository; in login mode `none` each visitor is an admin, as for `/api/settings`). Use the `admin` check of `apps/factory/src/http/settings.ts` (`can(user, 'admin', null, config)`).

1. `POST /api/settings/repositories/preview`, body `{ op: 'add' | 'replace' | 'remove', items }` (zod body in `apps/factory/src/http/bodies.ts`; for `remove`, `items` are `repo` names). Read the current `factory.yaml` with `parseDocument()` of the `yaml` library and change only the items of `repositories`: `replace` keeps the position, `add` appends, `remove` deletes. Comments, key order, and all other parts stay. The answer has the new text, the hash of the current file, the line diff, and the same fields as `POST /api/settings/validate` (errors of `parseConfigText()` with keys, `missingEnv`, `changed`, `restart`). Reuse `SettingsService` (`apps/factory/src/settings/service.ts`) for hash and validation. Errors: `add` of a repo that exists, `replace`/`remove` of a repo that does not exist. For `remove`, when the repository has tasks that are not finished, the answer lists them (key, URL) and marks the removal as refused. The save stays the existing `PUT /api/settings` with the hash: no second write path.
2. `GET /api/settings/repositories/installations?app=<name>`: the repositories of the installations of a GitHub App of `github.apps` (`GET /installation/repositories` with the installation token, see `apps/factory/src/github/auth.ts`), without the repositories already in `factory.yaml`, and the URL of the installation settings on GitHub. Add the call to `CodeHost` (`apps/factory/src/github/code-host.ts`), `github.ts`, and the simulated code host.
3. `POST /api/settings/repositories/check`: run `diagnoseRepository()` of `apps/factory/src/repo-checker.ts` on a candidate item that is not saved (merge it with `defaults.repository` as the config does). Return the same check results as `GET /api/repositories`. Tell `missingEnv` when a `tokenEnv` is not set.
4. `POST /api/settings/repositories/label`: create the `factory` label (the `label` of the item) with the App or the token of the repository. Refuse with a clear error when `github.write` is `false`. Add the call to `CodeHost` and the simulated code host.
5. `POST /api/settings/repositories/export`, body `{ repos?: string[], mode: 'written' | 'resolved' }`: `written` gives the items exactly as in the file (a `repositories:` YAML text, from the document nodes, comments kept); `resolved` gives the items after the merge with `defaults.repository` and `pipelineLimits`.
6. `POST /api/settings/repositories/import`, body `{ text }`: accept a `repositories:` list or one item. For each item give its state: `new`, `changed` (with a diff of the item), `identical`, or `error` (for example an unknown `app`, `environment`, or runner label, or a schema error). Compare with the item as written in the file, so that an export "as written" imported on the same factory gives only `identical`.

No answer, log line, or export contains a secret value: only names of variables and Apps. Put the YAML document logic in a new module (for example `apps/factory/src/settings/repositories.ts`) and the routes in a new route file registered next to the settings routes.

Documents: in `docs/DECISIONS.md` record one write path through `PUT /api/settings`, edits with `parseDocument()`, no `enabled` key (remove a repository to stop it), export and import; remove the sentence "A form to add repositories and tokens in the dashboard comes later". In `docs/ALTERNATIVES.md` add the `enabled` key and secret values in the dashboard (not selected). Follow the no-comment rule of `CLAUDE.md`.

### Acceptance criteria

- Preview `add` appends the item, `replace` keeps its position, `remove` deletes it; the comments and the order of other keys of factory.yaml stay (tests with a commented file).
- Preview returns the text, hash, diff, errors with keys, missingEnv, changed, and restart in the format of /api/settings/validate; a save of the text with PUT /api/settings and an old hash gives 409 and the file does not change.
- Preview `remove` of a repository with tasks that are not finished is refused and lists the tasks.
- The installations endpoint lists the repositories of an App installation without those in factory.yaml (test with the simulated code host).
- The check endpoint returns the diagnoseRepository results for an unsaved item; the label endpoint creates the label and is refused when github.write is false.
- Export written then import on the same factory gives only `identical`; import with an unknown app gives an `error` row.
- Each new endpoint gives 403 to a non-admin user and to an approver of the same repository (test for each endpoint).
- No answer or log line contains a secret value (test).
- docs/DECISIONS.md and docs/ALTERNATIVES.md are updated; the build, lint, and tests pass.

## Story `bootstrap-pr`: Bootstrap PR for `.ai-factory/` from templates in the factory

Depends on: none. Areas: apps/factory/templates, apps/factory/src/bootstrap.

Add the server part of "Bootstrap `.ai-factory/`" of the epic issue. No dashboard changes in this story.

- Template files in `apps/factory/templates/ai-factory/` (not text in the code): `pipeline.yaml` with the main keys and short instructions that tell how to set each value (see `docs/PIPELINE.md` and `apps/factory/src/pipeline/schema.ts`), and `check.sh` that the owner must complete. Make sure the templates are in the factory Docker image and are found at run time.
- An endpoint `POST /api/repositories/:owner/:name/bootstrap` (admin only, `403` for other users, also for an approver of the same repository), for a repository of `factory.yaml`, and also for an unsaved candidate item (body with the item) so that the "Add repository" dialog can use it before the save.
- Refuse with a clear error when `github.write` is `false`.
- The factory makes a branch (a fixed name, for example `ai-factory/bootstrap`) from the default branch, commits the template files under `.ai-factory/`, and opens a PR with the author and the access (App or token) of the repository, as the other PRs of the factory. The PR description tells what to change before the merge. The factory does not merge it.
- If an open bootstrap PR exists, return its link and do not open a second PR. Add a `GET` (or a field in the answer) that tells the link of an open bootstrap PR.
- Add the needed calls to `CodeHost` (`apps/factory/src/github/code-host.ts`): create a branch, commit files, find an open PR by head; implement them in `github.ts` and in the simulated code host (`simulated-pr.ts` or its equivalent).
- `docs/DECISIONS.md`: record the bootstrap PR decision (templates as files, no merge, one open PR, the check stays red until the merge because a task reads `.ai-factory/` only from the default branch).

Follow the no-comment rule of `CLAUDE.md` (shell and YAML templates may have comments that tell a person how to set a value).

### Acceptance criteria

- With the simulated code host, the bootstrap endpoint opens one PR with `.ai-factory/pipeline.yaml` and `.ai-factory/check.sh` from the template files; a second call returns the link of the open PR and does not open a second PR.
- The endpoint is refused when github.write is false.
- The endpoint gives 403 to a non-admin user and to an approver of the same repository (test).
- The template pipeline.yaml is valid for the pipeline schema (test).
- The templates are included in the factory image; docs/DECISIONS.md is updated; the build, lint, and tests pass.

## Story `yaml-json-schema`: JSON Schema of factory.yaml in the YAML editor: autocompletion, hover descriptions, and line errors

Depends on: none. Areas: apps/dashboard/src/components/YamlEditor.vue.

Implement "JSON Schema in the YAML editor" of the epic issue.

- Generate a JSON Schema of `factory.yaml` from the zod schema (`FileSchema` in `apps/factory/src/config.ts`) with `z.toJSONSchema()`. Give it to the dashboard with an endpoint (for example `GET /api/settings/schema`, admin only like the other settings endpoints) or a build file. Add `.describe()` texts to the main keys so that hover shows a description, where they are missing.
- Also expose the schema of one item of `repositories[]` so that the "Advanced YAML" tab of the later repository dialog can validate one item.
- `apps/dashboard/src/components/YamlEditor.vue`: an optional `schema` prop. With it, the editor gives autocompletion of the keys, the description of a key on hover, and errors at the line (lint) before "Save and apply". Select a CodeMirror 6 package for JSON Schema in YAML (for example `codemirror-json-schema`) with a pinned version, or write a small extension; record the tool choice in `docs/DECISIONS.md` and rejected tools in `docs/ALTERNATIVES.md`.
- `SettingsView.vue` passes the schema of the full file to the editor.

Follow the no-comment rule of `CLAUDE.md`.

### Acceptance criteria

- The schema endpoint (or build file) returns a JSON Schema generated from FileSchema; a test checks that a valid factory.yaml example validates and a wrong key is reported.
- On the Settings page the YAML editor shows key autocompletion, a description on hover, and an error at the line of a wrong value.
- The schema of one repository item is available for the repository dialog.
- The schema endpoint gives 403 to a non-admin user if it is an endpoint.
- The build, lint, and tests of the factory and the dashboard pass.

## Story `repo-page-ui`: Repositories page: Add, Edit, Duplicate, Remove dialogs, bootstrap and label buttons, export and import

Depends on: repo-edit-api, bootstrap-pr. Areas: apps/dashboard/src/views/RepositoriesView.vue, apps/dashboard/src/components/repositories.

Implement the dashboard part of the epic issue on `apps/dashboard/src/views/RepositoriesView.vue`, with the endpoints of the stories `repo-edit-api` and `bootstrap-pr` (read their code for the exact routes and bodies).

- Only an admin sees the buttons (the dashboard check only hides them; the server protects). A non-admin sees the page as now.
- "Add repository" dialog with four steps: 1. Access: select an App from `github.apps` and one or more repositories of its installations (with the link to the installation settings), or type a `tokenEnv` name (show the restart message when it is missing). 2. Checks of the candidate before the save, with "Create label" and "Bootstrap `.ai-factory/`" buttons, enabled only when `github.write` is `true`. 3. Basic fields (`label`, `runsOn`, `agent`, `environment`, `authors`, `access.viewers`, `access.approvers`) and an "Advanced YAML" tab that shows the YAML of only this item in `YamlEditor.vue` (pass the item JSON Schema if the story `yaml-json-schema` is merged); the form and the tab show the same item. 4. Preview: the diff, errors, restart keys, and "Save" with `PUT /api/settings` and the hash; a `409` shows the same conflict message as the Settings page. With more than one repository selected, steps 3-4 apply the same fields to each.
- Card actions: Edit (no step 1, `op: 'replace'`), Duplicate (copy of the item, step 1 for the new repository, `op: 'add'`), Remove (confirmation with the diff; when the repository has unfinished tasks, show their links and disable the removal), Bootstrap (when the `.ai-factory/` check fails; show the link of an open bootstrap PR), Export.
- Export: select repositories, "As written" or "Resolved", copy or download.
- Import: paste text or upload a `.yaml` file; a table with each item and its state (`new`, `changed` with item diff, `identical`, error); an action per row (add, replace, skip; `identical` always skipped; error rows cannot be saved); then the usual preview and save.
- Never ask for or show a secret value.
- Put the dialogs in new components (for example `apps/dashboard/src/components/repositories/`) and share the diff and conflict display with `SettingsView.vue` where possible.
- `README.md`: how to add a repository from the dashboard.

Add unit tests for the dashboard logic that is not in templates (for example the import action selection and the multi-repository item build). Follow the no-comment rule of `CLAUDE.md`.

### Acceptance criteria

- An admin adds a repository of a GitHub App installation from the Repositories page; the saved factory.yaml keeps its comments and key order, and a copy of the old file is in history/.
- The dialog shows the check results before the save; Create label and Bootstrap work from the dialog and the card, and are disabled when github.write is false.
- Edit, Duplicate, and Remove go through the same preview and save; Remove is disabled for a repository with unfinished tasks.
- A save after a change of the file by another person shows the conflict message.
- Export as written, then import on the same factory shows only identical rows; an error row cannot be saved.
- A non-admin user sees no edit, export, import, label, or bootstrap buttons.
- README.md tells how to add a repository from the dashboard; the build, lint, and tests pass.
