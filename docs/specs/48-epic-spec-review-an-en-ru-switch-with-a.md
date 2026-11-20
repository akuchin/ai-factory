## Summary

Problem: the spec review is only in English. A person who reads Russian faster must read the full spec and write each comment in English.

Idea: the review gets a switch `EN | RU`. The factory translates each block of the English spec with a CLI agent (the simulated translator in stage 1) and keeps the translation only in a database table by the block hash. The block IDs and the line ranges stay those of the English source, so comments stay on the same lines. A comment in Russian is translated to English before the save; the agent gets English. Git and the PR stay in English.

Order:
1. `translation-core`: the server part with `SimTranslator`, the cache, the automatic translation, the endpoint, the settings, and the documents.
2. `review-ru-switch` (after 1): the switch in the dashboard.
3. `cli-translators` (after 1, at the same time as 2 and 4): the Claude and Copilot translators in a short container.
4. `comment-translation` (after 2): comments in Russian.

```mermaid
graph TD
  core[translation-core] --> sw[review-ru-switch]
  core --> cli[cli-translators]
  sw --> com[comment-translation]
```

## translation-core: Translator interface, SimTranslator, spec_translations cache, automatic translation of a new spec version, and the translation endpoint

Depends on: none.

Add the server part of the spec translation (epic #48), with only the simulated provider.

Changes:
- New folder `apps/factory/src/translation/`:
  - `Translator` interface: `translateBlocks(lang, items: {hash, kind, text}[]) -> {hash, text}[]` and `translateComment(text, from, to) -> text`. `lang` is a parameter from the start; only `ru` is supported (other values give a 400 in the API).
  - `SimTranslator`: no LLM. It adds `[ru] ` before the text of each block; for a comment RU→EN it adds `[en] `. Let the sim mode fail on request (for example, a comment text that contains `sim:fail-translation`), so the tests and the dashboard can show the failure flow of a later story.
  - The block check: `splitBlocks()` (from `packages/shared/src/blocks.ts`) of the translated text must give exactly one block of the same `kind`. Otherwise the block is not saved and stays in English.
  - The blocks `code` and `mermaid` are never sent to the translator.
  - Provider selection from the main `agent` (`factory.defaults.yaml` `agent`): `simulated` gives `SimTranslator`. For `claude-code` and `copilot-cli`, return no translator for now (the story `cli-translators` adds them); the endpoint then returns an empty map, and the dashboard shows English.
- New migration `0018_spec_translations.sql`: table `spec_translations (block_hash, lang, model, text)`, key `(block_hash, lang)`. Store functions in `apps/factory/src/db/store.ts` to read the cached hashes and to save new ones.
- The cache: a new version sends only the hashes that are not in the table.
- The agent replies (`SpecCommentDto.reply`) and the open questions (question text and options) of a version are translated and cached by the same text hash (`textHash()`), so one map covers all.
- A new Temporal activity translates each new spec version (and plan version) right after the save, in the spec stage of `apps/factory/src/temporal/workflows.ts`. A failure of this activity must not fail the task: log it and continue. Do not change the round and spec change limits.
- `GET /api/tasks/:id/spec/:version/translation?lang=ru` in `apps/factory/src/http/server.ts`: a map `hash → text` for the blocks, the replies, and the questions of the version. If some hashes are not translated yet, the endpoint translates them on request. Add the DTO type to `packages/shared/src/api.ts`.
- Settings in `apps/factory/factory.defaults.yaml` and the schema in `apps/factory/src/config.ts`: `translation.level: light` (a model level), `translation.glossary` (a list of English terms that stay in English: `pull request`, `workflow`, `runner`, ...), `translation.maxCostUsd` for one translation. No default values in the code.
- `docs/DECISIONS.md`: a new subsection about the translation in "Spec format and view" (the translation only in the database, the English source is the reference for IDs and lines, provider follows the main agent, short container from the agent image, no runner).
- `docs/ALTERNATIVES.md`: the six alternatives of the issue with their reasons (browser translation, `spec.ru.md` by the spec agent, direct Anthropic API call, CLIs in the factory image, translation on a runner, translation of Mermaid labels).

The approved spec in the task branch and in the PR does not change: no translation goes to Git.

Acceptance criteria:
- `pnpm` build, lint, and all tests pass.
- Tests: the block check (a translation with two blocks or another kind is rejected), the cache by `block_hash` (v2 sends only the changed blocks), the provider selection (`simulated` gives `SimTranslator`, no container), and `SimTranslator`.
- In the simulated mode, a new spec version gets its translation with no request; the GET endpoint returns `[ru] ` texts for blocks, replies, and questions, and no entry for code and mermaid blocks.
- `translation.*` settings are only in `factory.defaults.yaml`.
- `docs/DECISIONS.md` and `docs/ALTERNATIVES.md` are updated.

## review-ru-switch: Dashboard: EN | RU switch in the spec review that shows the translated blocks, replies, and questions

Depends on: translation-core.

Add the RU mode to the spec review (epic #48). The server endpoint `GET /api/tasks/:id/spec/:version/translation?lang=ru` exists (story `translation-core`).

Changes:
- `apps/dashboard/src/api.ts`: a function that gets the translation map.
- `apps/dashboard/src/storage.ts`: the selected language stays in `localStorage` (a personal setting). Add a test in `apps/dashboard/test/storage.test.ts`.
- `SpecReview.vue`: the switch `EN | RU` next to `Document / Changes`. In the RU mode, each block shows `translation[b.hash] ?? b.text`. `b.id`, `startLine`, `endLine`, and the 💬 button stay those of the English block, so a comment refers to the same source lines in the two modes. A block with no translation (and each code and mermaid block) shows the English text; a non-code block with no translation gets a small mark `EN`.
- The Source mode and the Changes mode always show English.
- The agent replies of the comments and the open questions (`SpecQuestions.vue`) show the translated text in the RU mode (by `textHash()` of the English text from `packages/shared/src/blocks.ts`).
- The comment still sends the English `blockText` from the source; the composer does not change in this story (the comment translation is the story `comment-translation`).
- Do not show the cost of the translation.

Acceptance criteria:
- Build, lint, and tests pass.
- The switch `EN | RU` changes the text of the blocks; the selection stays after a page reload.
- In the RU mode, a comment on a block saves the same `blockId` and line range as in the EN mode.
- Code blocks, Mermaid diagrams, `inline code`, paths, and links stay unchanged in the RU mode; a block with no translation shows English with the mark `EN`.
- The Source mode and the Changes mode show only English.
- The agent replies and the open questions are translated in the RU mode.

## comment-translation: Comments in Russian: translation to English before the save, bodyOriginal, the mark "not translated", and a retry before the revision run

Depends on: review-ru-switch.

Let a person write a comment in Russian in the RU mode (epic #48). The `Translator` (story `translation-core`) and the RU mode of the review (story `review-ru-switch`) exist.

Changes:
- New migration (next number): `spec_comments` gets `body_original text null` and `translated boolean not null default true`.
- `POST /api/tasks/:id/comments/translate`: the Russian text in, the English text out (`Translator.translateComment`). It saves nothing. A translation error gives an error answer that the dashboard can show.
- `POST /api/tasks/:id/comments` gets the optional field `bodyOriginal` and the flag that the body is not translated. `checkNewComment()` in `apps/factory/src/http/comments.ts` keeps `blockText` from the English source, as now. `SpecCommentDto` (`packages/shared/src/api.ts`) gets `bodyOriginal` and `translated`.
- Dashboard composer, in the RU mode: "Add comment" sends the text to the translate endpoint and shows the English text; the person can change it and confirms the save. The factory saves `body` (English) and `bodyOriginal` (Russian). If the translation fails, the person can save the Russian text: `body` is the Russian text, `translated` is false, and the comment shows the mark "not translated". The RU mode shows `bodyOriginal`; the EN mode shows `body`.
- Before the revision run ("Request changes"), the factory tries again to translate each comment with `translated = false` (in the collection of the comments in `apps/factory/src/temporal/agent-input.ts`, or in an activity before it). On success it updates `body` and `translated`. If it fails again, the agent gets the Russian text.
- The agent gets only `body` and the English `blockText`.
- Use the sim failure trigger of `SimTranslator` for the tests.

Acceptance criteria:
- Build, lint, and tests pass.
- A comment in Russian shows the English translation before the save; the person can change it; the agent gets the English `body`; the RU mode shows `bodyOriginal`.
- If the comment translation fails, the comment saves in Russian with the mark "not translated"; the factory tries again before the revision run, and sends the Russian text if the retry fails.
- Tests for the comment flow with a failed translation and for the retry before the revision run.

## cli-translators: ClaudeCliTranslator and CopilotCliTranslator in a short container from the agent image

Depends on: translation-core.

Add the real translators (epic #48). The `Translator` interface, the provider selection, and the `translation.*` settings exist (story `translation-core`).

Changes:
- `ClaudeCliTranslator`: the unmodified Claude Code CLI (`claude -p --output-format json`) with the model of `translation.level` from `claude.models`.
- `CopilotCliTranslator`: the Copilot CLI with the model from `copilot.models`.
- The CLI runs in a short container from the agent image (`claude.image` / `copilot.image`, `agent-base:1`). The factory starts it with its own `docker` CLI, with code similar to `apps/factory/src/agent/container-agent.ts` (reuse `execWithTimeout`, `shQuote`, the credential selection of `apps/factory/src/agent/credentials.ts`). No runner takes part. The credentials come from `claude.credentialEnv` or `copilot.credentialEnv`. Do not print secrets.
- The input is a JSON list `{hash, kind, text}`; the output is the same list with the translated text. Parse the output strictly; a block with an invalid output stays English (the block check of `translation-core` applies).
- The prompt (a file in `apps/factory/prompts/` or next to the code): translate the technical text fully; keep an English term only when Russian has no stable term, and keep the terms of `translation.glossary`; do not change `inline code`, paths, identifiers, links, or Markdown markup. For a comment: translate Russian to English with the same rules.
- `translation.maxCostUsd`: pass it to the CLI where it supports a cost limit, or stop the translation when the reported cost is larger.
- Provider selection: `claude-code` gives `ClaudeCliTranslator`, `copilot-cli` gives `CopilotCliTranslator`.
- Tests with a fake docker command (as the existing `docker-agent.test.ts`): the command line, the parse of the output, an invalid output, and the selection.

Acceptance criteria:
- Build, lint, and tests pass.
- The translator follows the main `agent`: `claude-code` → `ClaudeCliTranslator`, `copilot-cli` → `CopilotCliTranslator`, `simulated` → `SimTranslator` with no container.
- The translation container uses the agent image and the agent credentials, and no runner.
- Tests for the command line, the output parse, an invalid output, and the provider selection.
