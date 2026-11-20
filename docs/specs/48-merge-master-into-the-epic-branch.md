## Summary

**Problem**
- The epic branch (the Russian translation of the spec review) cannot merge into the default branch `master`. `master` got the Settings page, which applies a new factory configuration with no restart. Three files conflict.

**Idea**
- Merge `master` into the task branch and keep the two features. On `master`, the parts of the factory read the configuration through a holder that can change at run time. On the epic, the translator got a fixed copy of the configuration at the start. The translator now asks the holder for the current configuration at each call, so a change of the agent or of the translation settings on the Settings page applies with no restart.
- The two branches each added a database migration with the number 0018. The epic migrations get the next free numbers, so a database that already has the `master` migrations can apply them.

**What the agent will do**
1. Run the merge of `origin/master` and resolve the conflicts in `apps/factory/src/main.ts`, `apps/factory/src/http/server.ts`, and `apps/dashboard/test/api.test.ts`, so that the code has the configuration holder and the translator.
2. Wrap the translator in `apps/factory/src/main.ts`, so that each call uses the current configuration.
3. Rename the two epic migrations in `apps/factory/migrations/` to 0019 and 0020, after the 0018 migration of `master`.
4. Fix each type error and test failure that the merge causes, then run the check of the project.
5. Add one line to the translation part of `docs/DECISIONS.md` that tells the translator follows the current configuration.

**Result**
- Before: the epic branch conflicts with `master`. After: the branch has all of `master`, the Settings page and the Russian review both work, and the check passes.

**No change**
- The translation behavior, the dashboard, the API, and the Settings page stay as they are on their branches. The old specs in `docs/specs/` keep their text.

**Risks and assumptions**
- No database outside tests ran the epic migrations with the old numbers. If a database did, it needs a manual fix of the migration table.
- The translator now follows a change of the configuration with no restart. The alternative is to list the translation settings as "restart needed" (see the open question).

## Goal

The task branch contains `origin/master`. The behavior of the merged epic stories and the new behavior of `master` stay. The check of the project passes.

## Current behavior

- `git merge origin/master` stops with content conflicts in:
  - `apps/factory/src/main.ts`: the epic calls `createActivities({ config, ..., translator })`, `new Poller(config, ...)`, `new RepoChecker({ config, ... })`, and `startHttpServer({ config, ..., translator })`. `master` uses `holder` (`ConfigHolder`, the configuration that the Settings page can replace at run time), a `get config()` getter for the activities, and a new `settings` (`SettingsService`) dependency.
  - `apps/factory/src/http/server.ts`: in `buildHttpApp`, the epic reads `config` and `translator` from `deps`. `master` reads `holder` and `startConfig = holder.current()`.
  - `apps/dashboard/test/api.test.ts`: the two branches add different `describe` blocks at the same place.
- Both branches add a migration with the number 0018: `0018_spec_translations.sql` (epic) and `0018_task_settings.sql` (`master`). `apps/factory/src/db/migrations.ts` runs node-pg-migrate with `checkOrder: true`. A database that already ran `0018_task_settings` refuses `0018_spec_translations`, because that name sorts before an applied migration.
- `main.ts` makes the translator one time with `translatorFor(config)`. `ClaudeCliTranslator` and `CopilotCliTranslator` keep the `claude`, `copilot`, and `translation` values of the start. On `master`, all keys except the restart keys (`runners`, `authProviders`, `temporal`, `publicUrl`, `simulation`) apply with no restart, and the agents read `holder.current()` at each run.

## Required behavior

- The branch contains `origin/master` as a merge commit parent.
- The factory starts with `holder`, `settings`, and the translator.
- A reload of `agent`, `claude`, `copilot`, or `translation` changes the translator for the next translation, with no restart.
- The migrations apply in order on a new database and on a database that has the `master` migrations up to `0018_task_settings`.

## Requirements

- R1. `git merge-base --is-ancestor origin/master HEAD` succeeds after the commit of the factory.
- R2. No file has conflict markers (`<<<<<<<`, `=======`, `>>>>>>>` at the start of a line).
- R3. `apps/factory/src/main.ts` passes `holder` (not a fixed `config`) to the activities (`get config()`), `Poller`, `RepoChecker`, and `startHttpServer`, as on `master`. It also passes `settings` (from `master`) and `translator` (from the epic) to `startHttpServer`, and `translator` to `createActivities`.
- R4. The translator that `main.ts` passes calls `translatorFor(holder.current())` for each `translateBlocks` and `translateComment` call, and gives its `model` from the current configuration. With `agent: simulated`, it is a `SimTranslator` behavior with no container, as before.
- R5. `buildHttpApp` in `apps/factory/src/http/server.ts` takes `holder`, `startConfig`, `store`, `temporal` from `deps` and `translator = deps.translator ?? null`. The translation routes and the comment translation route keep their behavior and their tests.
- R6. `apps/dashboard/test/api.test.ts` contains the tests of the two branches: the epic tests at that place and the `settings` `describe` block of `master`.
- R7. `apps/factory/migrations/0018_spec_translations.sql` becomes `0019_spec_translations.sql`, and `0019_comment_translation.sql` becomes `0020_comment_translation.sql`. The content does not change. `0018_task_settings.sql` keeps its name.
- R8. The test helpers (`apps/factory/test/helpers/activities-env.ts`, the `setup` of `apps/factory/test/http.test.ts`, and the other tests that call `buildHttpApp` or `createActivities`) compile with the `master` dependencies (`holder`, `settings`) and keep the `translator` option of the epic.
- R9. `pnpm typecheck`, `pnpm lint`, and `pnpm test` pass.
- R10. `docs/DECISIONS.md`, subsection "Spec translation", has one new line: the translator follows the current configuration, so a reload of `agent`, `claude`, `copilot`, or `translation` applies to the next translation with no restart. The automatic merge of `docs/DECISIONS.md` and `docs/ALTERNATIVES.md` keeps the text of the two branches.

## Design

```mermaid
flowchart LR
  S[Settings page] -->|reload| H[ConfigHolder]
  H -->|current| T[translator wrapper]
  T -->|translatorFor| X{agent}
  X -->|simulated| Sim[SimTranslator]
  X -->|claude-code| C[ClaudeCliTranslator]
  X -->|copilot-cli| P[CopilotCliTranslator]
  T --> A[activities translateSpec]
  T --> R[HTTP translation routes]
```

- Steps:
  1. `git merge origin/master`.
  2. `main.ts`: take the `master` side of each conflict and add `translator` to `createActivities({ get config() {...}, ..., translator })` and to `startHttpServer({ holder, store, temporal, translator, recheckRepositories, settings })`.
  3. Replace `const translator = translatorFor(config)` with a small object that implements `Translator` and delegates each call to `translatorFor(holder.current())`. `model` is a getter. The object is new and cheap at each call: the CLI translators keep no state between calls.
  4. `server.ts`: `const { holder, store, temporal } = deps; const startConfig = holder.current(); const translator = deps.translator ?? null;`. Replace each remaining epic use of `config.` in the file with `startConfig.` or `holder.current()`, as `master` does for the same kind of value.
  5. `api.test.ts`: keep the two sides.
  6. `git mv` the two epic migrations (R7).
  7. Run `pnpm typecheck`, `pnpm lint`, `pnpm test`, and fix each error that the merge causes. Do not change behavior.
- The old specs in `docs/specs/` keep the old migration names: they are a record of the plan at that time.

## Tests

- No new test file. The existing tests of the two branches must pass: `http.test.ts` (translation routes, comment translation), `comment-retry.test.ts`, `comments.test.ts`, `settings.test.ts`, `config-holder.test.ts`, `api.test.ts`, and the store tests that run the migrations (`store-pg.test.ts`).
- Add one test in `apps/factory/test/` for the wrapper of R4, if the wrapper is in an exported function (for example `liveTranslator(holder)` in `apps/factory/src/translation/select.ts`): after `await holder.replace()` with `agent: claude-code`, `model` and the selected class change. Put the wrapper there so it can be tested.

## Out of scope

- A new translation feature, a change of the Settings page, or a change of the restart keys.
- A change of the old specs in `docs/specs/`.
- The stale line in `docs/DECISIONS.md` that tells "With `claude-code` or `copilot-cli` there is no translator yet" belongs to the epic stories. Do not change it in this merge.
