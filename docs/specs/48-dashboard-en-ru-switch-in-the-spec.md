## Summary

**Problem**
- The spec review shows the spec, the agent replies, and the open questions only in English, although the factory already keeps a Russian translation of each block.

**Idea**
- The review page gets a switch "EN | RU". In the RU mode, the page gets the translations of the shown version from the factory and shows the Russian text in place of each English paragraph, list, or table. The English block identity and line numbers stay, so a comment goes to the same source lines in the two modes. The browser remembers the selection.

**What the agent will do**
1. Add the call of the translation endpoint to `apps/dashboard/src/api.ts`, and the save of the selected language to `apps/dashboard/src/storage.ts`, so the selection stays after a reload.
2. Add `apps/dashboard/src/translation.ts`, which selects the text to show for a block, a reply, or a question, so this logic has tests.
3. Add the switch and the RU mode to `SpecReview.vue`, and give the translations to `SpecQuestions.vue` and `SpecComment.vue` for the questions and the agent replies.
4. Add the dashboard part of the translation decision to `docs/DECISIONS.md`.

**Result**
- Before: the review is only in English. After: one click shows the text blocks, replies, and questions in Russian; a block with no translation shows English with a small mark "EN".

**No change**
- The factory server, the database, the comment form, the version comparison view, code and diagrams, and the approved spec in the branch and the PR stay as now (English).

**Risks and assumptions**
- The review has no "Source" view, only "Document" and "Changes"; "Changes" stays English.
- With no translator for the real agents yet, the RU mode shows English with the mark "EN" on each text block.
- Text that a person wrote (comments, own answers) is not translated.

## Goal

A reviewer can read the spec or the plan, the agent replies, and the open questions in Russian in the dashboard. Comments on a block in the RU mode refer to the same English source block and lines as in the EN mode.

## Current behavior

- `SpecReview.vue` splits `current.content` with `splitBlocks()` and shows `b.text` of each block with `MarkdownBlock`. The view switch `Document / Changes` shows only when a previous version exists. The Changes view shows `diffLines()` of the two sources.
- The 💬 button opens the composer for `b.id`. `addComment()` sends `{version, blockId, body}`. The server takes `blockText` and the line range from the English source by `blockId`.
- The agent replies show in two places: the "Replies of the agent" list in `SpecReview.vue` (`c.reply`) and `SpecComment.vue` (`comment.reply`).
- `SpecQuestions.vue` shows `q.question` and `q.options`, and in the read-only form, `answerText()` of the selected option.
- The factory already has `GET /api/tasks/:id/spec/:version/translation?lang=ru` (story `translation-core`, merged). It gives `SpecTranslationDto` `{version, lang, translations}`, where `translations` maps `textHash()` of the English text to the Russian text. The map covers the non-code blocks, the replies with `replyVersion` equal to the version, and the question texts and options. The hash of a reply or a question is `textHash()` of the full untrimmed text. A missing hash means "no translation". With no translator, the map is empty.
- `apps/dashboard/src/api.ts` has no call of this endpoint. The dashboard has no language setting.

## Required behavior

- The spec header shows the switch `EN | RU` next to the versions and the `Document / Changes` switch. It shows also when the task has only one version.
- The selection is stored in `localStorage` and is read at the page load. An unknown or missing stored value gives `EN`.
- In the RU mode and the Document view, the page gets the translation map of the selected version. While the request runs, the blocks show English and the header shows a small "Translating…" text. If the request fails, the blocks show English, and the page shows the error in a small line next to the switch. The error does not block the review actions.
- In the RU mode, each block shows `translations[b.hash] ?? b.text`. `b.id`, `b.startLine`, `b.endLine`, the element id `block-<id>`, the "changed" mark, the comments of the block, and the 💬 button stay those of the English block.
- `code` and `mermaid` blocks always show the English text and get no mark.
- After the map loads, a non-code, non-mermaid block with no translation shows English and the mark `EN`, with the tooltip "No translation".
- The Changes view always shows the English diff, in the two modes.
- In the RU mode, the agent reply in the "Replies" list and in `SpecComment.vue` shows `translations[textHash(reply)] ?? reply`. The question text and each option in `SpecQuestions.vue` show the translation the same way, in the editable form and in the read-only answer. The radio values stay the option indexes, so the sent answers do not change.
- These texts are not translated: the comment body, the quote of the block (`blockText`), the own answer of a person, and the labels of the page.
- A comment that the person adds in the RU mode sends the same `{version, blockId, body}` as in the EN mode.
- When the person selects another version, the page gets the map of that version. A map that was loaded for a version is kept in memory for the life of the component and is loaded again when the number of agent replies of the version changes.
- The page does not show the cost of the translation.

## Requirements

- R1. `api.ts` has `specTranslation(id, version, lang)` that calls `GET /api/tasks/:id/spec/:version/translation?lang=<lang>` and returns `SpecTranslationDto`.
- R2. `storage.ts` has `readSpecLang(): 'en' | TranslationLang` and `writeSpecLang(lang)`, with one storage key. `readSpecLang()` returns `'en'` for a missing value, an unknown value, or blocked storage, and returns `'ru'` after `writeSpecLang('ru')`.
- R3. `apps/dashboard/src/translation.ts` has `blockView(block, translations)` that returns `{text, untranslated}`. For `code` and `mermaid` it returns the English text and `untranslated: false`. For another kind, it returns the translation if the map has `block.hash`, else the English text and `untranslated: true`. With no map (`null`, EN mode or not loaded yet), it returns the English text and `untranslated: false`.
- R4. `translation.ts` has `translated(text, translations)` that returns `translations[textHash(text)] ?? text`, and the text when the map is `null`.
- R5. `SpecReview.vue` shows the switch `EN | RU` with `TRANSLATION_LANGS` for the RU part. A click stores the selection with `writeSpecLang()`. A reload keeps the selection.
- R6. In the RU mode and the Document view, the blocks show the text of R3, and a block with `untranslated: true` shows the mark `EN`. `b.id`, the line range, and the 💬 button stay those of the English block, so `addComment()` sends the same `blockId` in the two modes.
- R7. The Changes view shows the English diff in the two modes. The page does not call the endpoint for the Changes view.
- R8. In the RU mode, the agent replies in `SpecReview.vue` and `SpecComment.vue`, and the question texts and options in `SpecQuestions.vue`, show the text of R4. `SpecComment.vue` and `SpecQuestions.vue` get an optional prop `translations: Record<string, string> | null`. With no prop, they show English as now.
- R9. A failed request shows English and an error line. The approve, request changes, answer, and comment actions stay available.
- R10. The dashboard shows no translation cost.
- R11. `docs/DECISIONS.md` "Spec translation" tells: the switch and its storage in the browser, the English block identity in the RU mode, the mark `EN`, the English Changes view, and the parts that are not translated.
- R12. Build, lint, and tests pass.

## Design

### Files

- `apps/dashboard/src/api.ts`: add `specTranslation: (id, version, lang) => request<SpecTranslationDto>('GET', \`/api/tasks/${id}/spec/${version}/translation?lang=${lang}\`)`. Import `SpecTranslationDto` and `TranslationLang` from `@ai-factory/shared`.
- `apps/dashboard/src/storage.ts`: add `type SpecLang = 'en' | TranslationLang`, the key `spec-lang` (the same style as `VIEW_KEY` in `BoardView.vue`), `readSpecLang()` with a check against `TRANSLATION_LANGS`, and `writeSpecLang()`. They use `readStored()` and `writeStored()`.
- `apps/dashboard/src/translation.ts`: `blockView()` and `translated()` (R3, R4). `NOT_TRANSLATED` is the set `code`, `mermaid`, the same as in `apps/factory/src/translation/service.ts`. If `packages/shared` has no shared constant, keep a local set with a comment that it must match the factory set.
- `SpecReview.vue`:
  - `lang = ref(readSpecLang())`; a `setLang()` that sets it and calls `writeSpecLang()`.
  - `maps = ref(new Map<string, Record<string, string>>())` with the key `<version>:<replyCount>`. A `watch` on `[lang, current version, reply count of the version, view]` loads the map with `api.specTranslation()` when `lang === 'ru'`, the view is `document`, and the key is not in `maps`. A request that ends after the key changed does not change the shown state.
  - `translations = computed(() => lang === 'ru' ? maps.get(key) ?? null : null)`.
  - The block template uses `blockView(b, translations)` for the text and the mark. `MarkdownBlock` gets `:text="view.text"`. The `mermaid` prop stays `b.kind === 'mermaid'`.
  - The replies list uses `translated(c.reply, translations)`. `SpecComment` and `SpecQuestions` get `:translations="translations"`.
  - The switch uses the classes of `.views`. The mark `EN` uses `badge`.
- `SpecQuestions.vue`: `translated(q.question, translations)`, `translated(o, translations)` in the option labels and in `answerText()`.
- `SpecComment.vue`: only the reply line uses `translated(comment.reply, translations)`. The body stays as now. The story `comment-translation` changes the body later.

### Data flow

```mermaid
sequenceDiagram
  participant P as Person
  participant R as SpecReview.vue
  participant S as localStorage
  participant F as Factory API
  P->>R: click RU
  R->>S: save "ru"
  R->>F: GET translation of version N, lang ru
  F-->>R: map hash to Russian text
  R->>R: show translation or English with mark EN
  P->>R: comment on a block
  R->>F: POST comment with the English block id
```

## Tests

- `apps/dashboard/test/storage.test.ts`: `readSpecLang()` gives `en` with no value, with an unknown value (`de`), and when `getItem` throws; it gives `ru` after `writeSpecLang('ru')` (R2).
- `apps/dashboard/test/translation.test.ts` (new):
  - a paragraph with a translation gives the Russian text and `untranslated: false`;
  - a paragraph with no translation gives English and `untranslated: true`;
  - a `code` block and a `mermaid` block give English and `untranslated: false`, also when the map has their hash;
  - the `null` map gives English and `untranslated: false`;
  - `translated()` finds a reply by `textHash()` of the full text and gives the text when the hash is missing or the map is `null` (R3, R4).
- `apps/dashboard/test/api.test.ts`: `specTranslation(3, 2, 'ru')` calls `/api/tasks/3/spec/2/translation?lang=ru` with `GET` (R1).
- Build, lint, and all tests pass (R12). A manual check with the simulated factory: the RU mode shows `[ru] ` texts, a comment in the RU mode has the same `blockId` and lines as in the EN mode, and the Changes view is English.

## Out of scope

- The Russian comment flow: the translation of a comment to English, `bodyOriginal`, the mark "not translated", and the retry (story `comment-translation`).
- The CLI translators (story `cli-translators`).
- Changes on the factory server, the translation endpoint, the cache, and the settings.
- The translation of the block quote, the comment body, the own answers, and the page labels.
- The translation cost in the dashboard.
