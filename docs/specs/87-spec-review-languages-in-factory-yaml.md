## Summary

**Problem**
- The spec review offers only English and Russian. Russian is fixed in the code, so a new language (for example Italian for a demo) needs a code change, and all repositories get the same languages.

**Idea**
- The operator writes the list of review languages in the factory settings file, once for all repositories, and can replace it for one repository.
- The factory translates each spec version to the languages of its repository, the dashboard shows one tab for each language, and each comment remembers the language in which the person wrote it. Thus a new language needs only a settings change.

**What the agent will do**
1. Add the language list to the settings schema in `apps/factory/src/config.ts` and the default list (Russian) to `apps/factory/factory.defaults.yaml`, with a check of each code.
2. Replace the fixed language list in `packages/shared/src/spec.ts` with a free language code and a check of its format.
3. Make the factory use the list of the task repository: the translation step after a new spec version, the translation endpoint, and the comment translation (`apps/factory/src/temporal/translate.ts`, `apps/factory/src/http/routes/`).
4. Add a database migration that keeps the language of each comment, and set Russian for the old translated comments.
5. Make the dashboard show the language tabs of the task repository and show the original text of a comment only in its own language (`apps/dashboard/src/`).
6. Record the decision in `docs/DECISIONS.md`.

**Result**
- Before: tabs EN and RU for each repository; a code change for each new language. After: the tabs come from the settings of each repository; a new language needs only a settings change and a reload.

**No change**
- The spec in Git and in the PR stays English. The agent gets only English text. The other translation settings (model level, glossary, cost and time limits) stay global. The translation cache does not change.

**Risks and assumptions**
- A comment keeps its language when the operator later removes this language from the list: its retry still uses its own language.
- An old comment with an original text is Russian. Before this change, Russian was the only language.
- The "Save in Russian" button becomes "Save untranslated".

## Goal

Make the review languages a setting of `factory.yaml`, global and for each repository, and remove the fixed Russian language from the code.

## Current behavior

- `packages/shared/src/spec.ts:36`: `TRANSLATION_LANGS = ['ru'] as const`; `TranslationLang` is the union of this list.
- `apps/factory/src/temporal/translate.ts`: the activity `translateSpec` translates each version to each item of `TRANSLATION_LANGS`.
- `apps/factory/src/http/routes/spec.ts:19`: `GET /api/tasks/:id/spec/:version/translation?lang=` gives 400 for a language not in `TRANSLATION_LANGS`.
- `apps/factory/src/http/routes/comments.ts:48` and `apps/factory/src/translation/comments.ts:16` call `translateComment(text, 'ru', 'en')`. The warn log says "stays in Russian".
- `spec_comments` has `body_original` but no language. `commentBody()` in `apps/dashboard/src/translation.ts` shows `bodyOriginal` in each mode that is not EN.
- `apps/dashboard/src/storage.ts` accepts only an item of `TRANSLATION_LANGS`. `SpecReview.vue` builds the tabs from `TRANSLATION_LANGS` and has the buttons "Save in Russian".
- `SimTranslator.translateBlocks()` always adds `[ru] ` (`apps/factory/src/translation/sim.ts:14,16`).
- `factory.defaults.yaml:200` says "translation ... to Russian". `translation` in the schema has `level`, `glossary`, `maxCostUsd`, `maxSeconds`.

## Required behavior

- `translation.languages` sets the review languages besides English for all repositories. `repositories[].translation.languages` replaces it for one repository.
- The factory translates, accepts, and shows only the languages of the task repository, from the current configuration.
- Each comment with an original text keeps its language. The translation and the retry use this language.

## Requirements

- R1. `factory.defaults.yaml` has `translation.languages: [ru]` with a comment that tells how to set it. The strict schema accepts it. The comment of `translation` does not say "Russian".
- R2. Each item of a `languages` list is two lowercase letters (`/^[a-z]{2}$/`), is not `en`, and occurs one time only. A bad item, `en`, or a duplicate gives a configuration error with the key of the item. An empty list is valid.
- R3. A repository can have `translation: { languages: [...] }`. The repository object accepts no other key in `translation`. The repository list replaces the global list (no union). A repository with no `translation` uses the global list.
- R4. A function `repoLanguages(config, repo)` (in `apps/factory/src/config.ts` or next to `repoOf`) gives the list of a repository. All factory code reads the list through it.
- R5. `TRANSLATION_LANGS` does not exist. `TranslationLang` is `string`. `isTranslationLang(s)` in `packages/shared` gives true only for `/^[a-z]{2}$/` and not `en`. No source file outside tests and `factory.defaults.yaml` contains the literal `'ru'`.
- R6. The activity `translateSpec` reads the list of the task repository from `deps.config` at the time it runs, and translates the version to each item of it and to no other language. With an empty list it translates nothing and gives `{ ok: true }`. The workflow code and the activity input do not change.
- R7. `GET /api/tasks/:id/spec/:version/translation?lang=X` gives 400 when X is not in the list of the task repository. The error text names the permitted languages, or tells that the repository has no review languages.
- R8. `TaskDetailDto` has `translationLangs: string[]`, the list of the task repository from the current configuration.
- R9. Migration `apps/factory/migrations/0024_comment_lang.sql` adds `lang text null` to `spec_comments`, and sets `lang = 'ru'` on each existing row with `body_original is not null`. `null` means an English comment.
- R10. `POST /api/tasks/:id/comments/translate` takes `{ text, lang }`. It gives 400 when `lang` is not in the list of the task repository. It calls `translateComment(text, lang, 'en')`. The other answers (503, 502) do not change.
- R11. `POST /api/tasks/:id/comments` accepts `lang`. With `bodyOriginal`, `lang` is necessary and must be in the list of the task repository, else 400. With no `bodyOriginal`, a `lang` gives 400. The store saves `lang`, and `SpecCommentDto` has `lang: string | null`.
- R12. `retryCommentTranslations()` calls `translateComment(bodyOriginal ?? body, c.lang, 'en')` for each open comment with `translated = false` and a `lang`. The warn log says "Comment <id> stays untranslated (<lang>)". A comment with no `lang` is skipped.
- R13. `SimTranslator.translateBlocks(lang, ...)` adds `[<lang>] ` (after the block marker as now). `translateComment` keeps `[<to>] `.
- R14. The dashboard tabs are `EN` and the upper-case items of `task.translationLangs`, in the order of the list. With an empty list, the language switch is not shown and the review is English.
- R15. `readSpecLang(allowed)` in `apps/dashboard/src/storage.ts` gives the stored value only when it is in `allowed`, else `en`. A stored value that is not in the list of this task does not change the stored value.
- R16. `commentBody(c, lang)` gives `bodyOriginal` only when `lang !== 'en'` and `c.lang === lang` and `bodyOriginal` is not null. Else it gives `body`.
- R17. A comment written in a language tab is sent to the translate endpoint with this language and saved with this `lang`. The buttons "Save in Russian" become "Save untranslated"; this save also sends `lang`.
- R18. `docs/DECISIONS.md` records the decision (new subsection "Review languages") and the lines of "Spec translation" that name RU tell about the configured languages.

## Design

```mermaid
flowchart LR
  Y[factory.yaml translation.languages] --> C[repoLanguages config, repo]
  R[repository translation.languages] --> C
  C --> A[activity translateSpec]
  C --> E[GET translation?lang]
  C --> T[POST comments/translate]
  C --> D[TaskDetailDto.translationLangs]
  D --> UI[dashboard tabs]
  T --> S[(spec_comments.lang)]
  S --> RT[retry before revise or replan]
```

- Config: add `languages: z.array(LangCode)` with a `superRefine` for duplicates to `translation`. Add `translation: z.object({ languages: z.array(LangCode) }).strict().optional()` to the repository object. `LangCode` uses `isTranslationLang` from shared. `withItemDefaults` needs no change: the repository list replaces the global list by the read in `repoLanguages`.
- Replay: `translateSpec` is an activity, so the read of the current configuration is not a replay problem. The workflow does not change, so no `patched()` is necessary.
- The HTTP routes read the configuration through `ctx.holder.current()`, as the comment routes do now.
- The type `SpecLang` in the dashboard becomes `string` (`'en'` or a code). `SpecTranslationDto.lang` and `api.specTranslation()` take a `string`. `api.translateComment(id, text, lang)`.
- `domain/spec-comments.ts` passes `lang` from the body to the store; the check against the list is in the route (it needs the configuration).
- `db/comments.ts`: insert and select `lang`.
- A change of the list applies on the next request or the next activity, after the configuration reload. Translations of a removed language stay in the cache.

## Tests

- `config` tests: default `[ru]`; repository list replaces the global list; `[]` is valid; `EN`, `en`, `rus`, and `[it, it]` give errors with the key; an unknown key in the repository `translation` gives an error.
- Activity test: a repository with `[ru, it]` gets translations for `ru` and `it` only; a repository with `[]` calls no translator.
- `http.test.ts`: `?lang=it` gives 200 for a repository with `it` and 400 for a repository without it; `TaskDetailDto.translationLangs` is the list of the repository.
- Comment flow: translate with `lang: 'it'` calls `translateComment(text, 'it', 'en')`; a `lang` outside the list gives 400; save with `bodyOriginal` and no `lang` gives 400; the saved comment has `lang: 'it'`; the retry uses `it`.
- `store-pg` test: the migration sets `lang = 'ru'` for an old row with `body_original` and keeps `null` for the other rows.
- `translation-sim.test.ts`: `translateBlocks('it', ...)` gives `[it] `.
- Dashboard: `readSpecLang` with an allowed and a not-allowed stored value; `commentBody` for a RU comment in the RU, IT, and EN modes.
- `no-comments.test.ts` and the existing tests pass.

## Out of scope

- A glossary, a model level, or a cost limit for each language or repository.
- A translation of the spec in Git or in the PR.
- A review in a language other than English for the agent.
- Language names in the tabs (the tabs show the codes).
