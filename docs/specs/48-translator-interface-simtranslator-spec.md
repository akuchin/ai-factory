## Summary

**Problem**
- The spec, the agent replies, and the open questions are only in English, and the factory has no part that translates text.

**Idea**
- After a spec or plan version goes to review, the factory sends each text block (not code, not diagrams) to a translator and keeps the result in its database, keyed by a fingerprint of the English text, so a later version sends only the changed blocks. The dashboard reads "fingerprint → Russian text"; the English spec in Git does not change. Only the simulated translator (it puts `[ru] ` before the text) comes now.

**What the agent will do**
1. Add the translator contract, the simulated translator, the block check, and the selection from the main agent in `apps/factory/src/translation/`, with a translation table (a new migration) in `apps/factory/src/db/store.ts`, so each text is translated one time.
2. Add a translation step to the spec review in `apps/factory/src/temporal/workflows.ts` (a failure only writes a log line), the read endpoint in `apps/factory/src/http/server.ts`, and its type in `packages/shared/src/api.ts`.
3. Add the settings (model level, glossary, cost limit) to `apps/factory/factory.defaults.yaml`, and record the decision in `docs/DECISIONS.md` and the six rejected approaches in `docs/ALTERNATIVES.md`.

**Result**
- No translation → in the simulated mode each spec version in review has a Russian (simulated) text for each block, reply, and question.

**No change**
- The dashboard, the comments, the spec in the branch and in the PR, the round limits, the pipeline settings.

**Risks and assumptions**
- With Claude Code or Copilot there is no translator yet, so the dashboard shows English; the translator follows the main agent of the factory, not the agent of a repository; only versions that wait for a person are translated, and the review does not wait for it.
- The simulated failure text is `sim:translation-fail`, because `sim:fail-translation` also matches the old marker of a failed code step.

## Goal

Give the factory the server part of the spec translation: a translator interface, a simulated translator, a cache, an automatic translation of each reviewed version, and a read endpoint. The stories `review-ru-switch`, `comment-translation`, and `cli-translators` use it.

## Current behavior

- `packages/shared/src/blocks.ts` `splitBlocks()` splits a spec into blocks with `hash` (`textHash()`, FNV-1a 32 bit, of the block text) and `kind`.
- `specStage()` in `apps/factory/src/temporal/workflows.ts` runs the spec (or plan) step, then sets the state `spec_review` and waits for a signal.
- The agent replies are `StoredComment.reply` with `replyVersion`. The open questions are `SpecVersionDto.questions` (`SpecQuestion` with a question text and options).
- No translation code, table, setting, or endpoint exists.

## Required behavior

- In the simulated mode, a version that goes to `spec_review` gets its translation with no request.
- `GET /api/tasks/:id/spec/:version/translation?lang=ru` returns `hash → text` for the blocks, the replies, and the questions of the version. It translates the missing hashes on request.
- A translation failure never fails the task and never fails the endpoint.

## Requirements

R1. `apps/factory/src/translation/types.ts` exports `Translator` with `readonly model: string`, `translateBlocks(lang, items: TranslationItem[]): Promise<{hash, text}[]>` and `translateComment(text, from, to): Promise<string>`. `TranslationItem` is `{hash, kind, text}`; `kind` is a `SpecBlockKind` or `'text'` (a reply, a question, or an option).

R2. `packages/shared/src/api.ts` exports `TRANSLATION_LANGS = ['ru'] as const`, the type `TranslationLang`, and `SpecTranslationDto = { version: number; lang: TranslationLang; translations: Record<string, string> }`.

R3. `SimTranslator` (`translation/sim.ts`) has `model = 'simulated'`. `translateBlocks` returns `[ru] ` + text for each item. `translateComment(text, 'ru', 'en')` returns `[en] ` + text; to `ru` it returns `[ru] ` + text. If any input text contains `sim:translation-fail`, the call throws an error.

R4. `checkTranslation(item, text)` (`translation/check.ts`) accepts a block item only when `splitBlocks(text)` gives exactly one block and its kind is `item.kind`. It accepts a `'text'` item when the trimmed text is not empty. A rejected item is not saved.

R5. Items of kind `code` and `mermaid` are never given to `translateBlocks`, and the result has no entry for them.

R6. `translatorFor(config)` (`translation/select.ts`) returns a `SimTranslator` for `agent: simulated` and `null` for `claude-code` and `copilot-cli`. It starts no container.

R7. Migration `apps/factory/migrations/0018_spec_translations.sql` creates `spec_translations (block_hash text, lang text, model text, text text, created_at timestamptz default now())` with the primary key `(block_hash, lang)`.

R8. `Store.getTranslations(lang, hashes): Promise<Map<string, string>>` reads the cached texts. `Store.saveTranslations(lang, model, items)` inserts with `on conflict do nothing`.

R9. `translateVersion(deps, taskId, version, lang)` (`translation/service.ts`) collects the items of the version: the blocks of the spec text, each reply with `replyVersion = version`, each question text, and each option, with the hash `textHash(text)` for the replies and the questions. It removes duplicate hashes and the hashes in the cache, sends only the rest to the translator, checks each result (R4), saves the accepted ones, and returns the map of all known hashes of the version. A result with a hash that was not sent is ignored.

R10. When v2 differs from v1 in one block, the translation of v2 sends only that block (and the new replies and questions).

R11. A new activity `translateSpec({ taskId, version })` calls `translateVersion` with each language of `TRANSLATION_LANGS`. It catches each error, writes it to the factory log, and returns `{ ok: false, error }`. With no translator it returns `{ ok: true, skipped: true }`.

R12. `specStage()` calls `translateSpec` after `setState('spec_review', ...)` and before the wait, under `patched('spec-translation')`, so the old workflow histories replay. The call has its own activity options (one attempt, a timeout). A thrown error is caught. The round and spec change limits do not change.

R13. The endpoint (R2 type) uses the `view` access of the task. An unknown `lang` gives 400. An unknown version gives 404. With no translator it returns an empty map. When the translator throws, it returns the cached part with status 200 and writes the error to the log.

R14. `factory.defaults.yaml` has `translation: { level: light, glossary: [pull request, workflow, runner, ...], maxCostUsd: <value> }`. `config.ts` has a strict schema: `level` is one of `MODEL_TIERS`, `glossary` is a list of non-empty strings, `maxCostUsd` is a positive number. The code has no default value. The translator factory gets these values for the later CLI translators.

R15. `docs/DECISIONS.md` has a new subsection "Spec translation" under "Spec format and view". `docs/ALTERNATIVES.md` has a new section with the six rejected approaches of the issue and their reasons.

R16. The spec file in Git and in the PR does not change.

## Design

```mermaid
sequenceDiagram
  participant W as Workflow specStage
  participant A as Activity translateSpec
  participant S as translateVersion
  participant DB as spec_translations
  participant T as Translator
  W->>W: setState spec_review
  W->>A: translateSpec(taskId, version)
  A->>S: lang ru
  S->>DB: getTranslations(hashes)
  S->>T: translateBlocks(missing items)
  T-->>S: hash and text
  S->>S: checkTranslation
  S->>DB: saveTranslations(accepted)
  A-->>W: ok or error (logged)
  W->>W: wait for a review
```

- Folder `apps/factory/src/translation/`: `types.ts`, `sim.ts`, `check.ts`, `select.ts`, `service.ts`. `service.ts` takes `{ store, translator }`, so the tests need no Temporal and no HTTP.
- The worker and the server create the translator one time with `translatorFor(config)`. `Deps` gets `translator: Translator | null`.
- The translation settings come from `config.translation`. `SimTranslator` does not use them.
- The cache is global, not per task: the same text in two tasks has one translation. The model column tells which translator wrote it.
- The marker `sim:translation-fail` agrees with the rule that the issue markers are `\bsim:[a-z]+\b`: it reads as the unknown marker `sim:translation`, which the parser ignores.
- The activity proxy for `translateSpec` uses `startToCloseTimeout: '10 minutes'` and `maximumAttempts: 1`: these are Temporal options, not settings.

## Tests

- `test/translation-check.test.ts`: a one-block translation of the same kind passes; two blocks, another kind, and an empty text are rejected; a `'text'` item passes with a multi-line text.
- `test/translation-sim.test.ts`: `[ru] ` prefix for blocks, `[en] ` for a comment to English, the error for `sim:translation-fail`.
- `test/translation-select.test.ts`: `simulated` gives `SimTranslator`; `claude-code` and `copilot-cli` give `null`; no container is started.
- `test/translation-service.test.ts` with an in-memory store and a recording translator: code and mermaid blocks are not sent; v2 sends only the changed block; replies and questions are in the map; a rejected block is not saved; a translator error leaves the cache unchanged.
- `test/store-pg.test.ts`: `saveTranslations` and `getTranslations`, and a second save of the same key does not fail.
- `test/workflow.test.ts`: in the simulated mode a version in review has its translation; a failing translation does not fail the task.
- `test/server.test.ts` or the existing HTTP test file: the endpoint returns `[ru] ` texts for blocks, replies, and questions, no entry for code and mermaid, 400 for `lang=de`, an empty map with no translator.
- `test/config-defaults.test.ts`: `translation.*` is in `factory.defaults.yaml` and the schema rejects a missing field.

## Out of scope

- The dashboard switch and the display (story `review-ru-switch`).
- The comment translation flow, `bodyOriginal`, and the retry before a revision run (story `comment-translation`). `translateComment` exists, but no endpoint uses it.
- `ClaudeCliTranslator`, `CopilotCliTranslator`, and the short container (story `cli-translators`).
- Languages other than `ru`.
