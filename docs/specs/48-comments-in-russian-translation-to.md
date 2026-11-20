## Summary

**Problem**
- In the Russian (RU) mode of the spec review, a person must still write each comment in English, because the agent reads only English.

**Idea**
- When the person adds a comment in the RU mode, the dashboard first asks the factory for an English translation and shows it. The person corrects it and saves. The factory keeps the English text for the agent and the Russian text for the RU mode.
- If the translation fails, the person can save the Russian text. The comment gets the mark "not translated". Just before the agent starts the next spec version, the factory tries the translation again. If it fails again, the agent gets the Russian text.

**What the agent will do**
1. Add a database migration in `apps/factory/migrations/` and the store functions in `apps/factory/src/db/store.ts`, so that a comment keeps its Russian original and a "translated" flag.
2. Add the translation endpoint and the new comment fields in `apps/factory/src/http/server.ts`, `bodies.ts`, `comments.ts`, and `packages/shared/src/api.ts`, so that the dashboard can get the English text and save the two texts.
3. Add the second translation attempt to the collection of the comments for the agent in `apps/factory/src/temporal/agent-input.ts`, so that the agent gets English when the translator works again.
4. Change the comment form in `SpecReview.vue` and the comment view in `SpecComment.vue` (dashboard), so that the RU mode shows "translate → check → save" and the Russian text of a comment.
5. Update the translation decision in `docs/DECISIONS.md`.

**Result**
- Before: comments only in English. After: the person writes in Russian, checks the English text, and the agent gets English; a failed translation gives a Russian comment with the mark "not translated" and no lost work.

**No change**
- The EN mode form, the quote of the block (always the English source), the spec in Git and in the PR, the translation of the spec blocks, the pipeline settings.

**Risks and assumptions**
- With Claude Code or Copilot as the main agent there is no translator yet, so each RU comment is saved as "not translated" until the story of the CLI translators is merged.
- A comment that a person saved with a translation is not translated again. Only "not translated" comments get the second attempt.
- This changes the decision "the dashboard does not translate the comment body": new comments in the RU mode are translated.

## Goal

A person writes a review comment in Russian. The agent gets it in English. The person sees the Russian text in the RU mode.

## Current behavior

- `spec_comments` has `body` only. `NewCommentBody` (`apps/factory/src/http/bodies.ts`) accepts `version`, `body`, `blockId`.
- `checkNewComment()` (`apps/factory/src/http/comments.ts`) takes `blockText` from the English spec version.
- `Translator.translateComment(text, from, to)` exists (`apps/factory/src/translation/types.ts`). No code calls it. `SimTranslator.translateComment` returns `[en] <text>` and throws when the text contains `sim:translation-fail`.
- `translatorFor()` gives a translator only for the agent `simulated`. Else `deps.translator` is `null`.
- `collectInputs()` (`apps/factory/src/temporal/agent-input.ts`) reads `store.openComments()` for a `revise` or `replan` spec run and gives `blockText` and `body` to the agent.
- The dashboard (`SpecReview.vue`) has a general comment form and a block comment form. "Add comment" calls `api.addComment()` directly in the two modes. `SpecComment.vue` shows `comment.body`.

## Required behavior

```mermaid
sequenceDiagram
  participant P as Person (RU mode)
  participant D as Dashboard
  participant F as Factory
  participant T as Translator
  P->>D: Russian text, "Add comment"
  D->>F: POST comments/translate
  F->>T: translateComment(ru to en)
  alt success
    T-->>F: English text
    F-->>D: English text
    P->>D: correct the English text, "Save"
    D->>F: POST comments (body = English, bodyOriginal = Russian)
  else failure
    F-->>D: error
    P->>D: "Save in Russian"
    D->>F: POST comments (body = Russian, bodyOriginal = Russian, translated = false)
  end
  Note over F: Request changes, revision run starts
  F->>T: translateComment for each open comment with translated = false
  F->>F: success sets the English body, failure keeps the Russian body
```

## Requirements

- R1. A new migration `apps/factory/migrations/0019_comment_translation.sql` adds to `spec_comments` the columns `body_original text null` and `translated boolean not null default true`. The old comments keep `body_original = null` and `translated = true`.
- R2. `SpecCommentDto` (`packages/shared/src/api.ts`) gets `bodyOriginal: string | null` and `translated: boolean`. `NewCommentRequest` gets the optional fields `bodyOriginal?: string` and `translated?: boolean`.
- R3. `POST /api/tasks/:id/comments/translate` accepts `{ text: string }` (not empty after trim, at most `MAX_TEXT`) and returns `{ text: string }`: the result of `translator.translateComment(text, 'ru', 'en')`, trimmed. It saves nothing in the database. It needs the access `view` and the task state `spec_review` (else 409, as the comment endpoint).
- R4. The translate endpoint returns 503 with an `error` text when the factory has no translator, and 502 with an `error` text when the translator throws or returns an empty text. With `SimTranslator`, a text that contains `sim:translation-fail` gives 502.
- R5. `POST /api/tasks/:id/comments` saves `bodyOriginal` (trimmed; an empty value becomes `null`) and `translated` (default `true`). When `translated` is `false`, `bodyOriginal` is required, else 400. The other checks of `checkNewComment()` stay. `blockText` is always the text of the English block.
- R6. The answers to the open questions and the other automatic comments keep `bodyOriginal = null` and `translated = true`.
- R7. In a `revise` or `replan` spec run, before the read of the open comments, `collectInputs()` calls `translateComment(bodyOriginal ?? body, 'ru', 'en')` for each open comment with `translated = false`, when `deps.translator` is not `null`. On success, the store sets `body` to the English text and `translated` to `true`. The update applies only to a row that still has `translated = false`.
- R8. When the second attempt fails, the comment stays as it is, the run continues, and the agent gets the Russian `body`. The factory writes a log line with the comment ID and the error. A failure never fails the run.
- R9. The agent input has only `blockText` and `body` of each comment, as now. `bodyOriginal` and `translated` do not go to the agent.
- R10. In the EN mode, the comment forms work as now (one direct save).
- R11. In the RU mode, "Add comment" in the general form and in the block form calls the translate endpoint. On success, the form shows the English text in an editable field with the buttons "Save" and "Back". "Save" sends `body` = the (corrected) English text and `bodyOriginal` = the Russian text. "Save" is disabled when the English text is empty. "Back" returns to the Russian draft with no loss of text.
- R12. In the RU mode, when the translate endpoint fails, the form shows the error text and the button "Save in Russian". This button sends `body` = `bodyOriginal` = the Russian text and `translated = false`.
- R13. `SpecComment.vue` shows `bodyOriginal ?? body` in the RU mode and `body` in the EN mode. A comment with `translated = false` shows the mark "not translated" in the two modes.
- R14. `docs/DECISIONS.md`, section "Spec translation", tells the comment flow, the endpoint, the second attempt, and replaces the line "The dashboard does not translate the comment body".

## Design

### Database and store

- Migration `0019_comment_translation.sql`: `alter table spec_comments add column body_original text null, add column translated boolean not null default true;` with a Down part that drops the two columns, as the other migrations.
- `SpecCommentRow` and `toComment()` get the two fields.
- `Store.addComment()` gets `bodyOriginal: string | null` and `translated: boolean`.
- New `Store.setCommentTranslation(taskId, id, body): Promise<boolean>`: `update spec_comments set body = $3, translated = true, updated_at = now() where task_id = $1 and id = $2 and translated = false`. An activity can run again, so the condition makes the update idempotent.
- `NewComment` in `comments.ts` gets `bodyOriginal` and `translated`. `checkAnswers()` sets `null` and `true` (R6).

### HTTP

- `bodies.ts`: `NewCommentBody` gets `bodyOriginal: z.string().max(MAX_TEXT).optional()` and `translated: z.boolean().optional()`. New `TranslateCommentBody = z.object({ text: z.string().max(MAX_TEXT) })`.
- `checkNewComment()` does the check of R5.
- `server.ts`: the route `POST /api/tasks/:id/comments/translate` uses `withTask('view', ...)`, the `spec_review` check, and `deps.translator`. Fastify matches the static segment `translate` before the parameter route `:commentId`, and `:commentId` has no POST route, so the paths do not conflict.
- Shared types: `TranslateCommentRequest { text }` and `TranslateCommentResponse { text }`.

### Second attempt before the revision run

- New function `retryCommentTranslations(deps, taskId, emit)` in `apps/factory/src/translation/comments.ts`. It reads `openComments()`, selects `translated = false`, and calls the translator one comment at a time, so one bad comment does not block the others.
- `collectInputs()` calls it in the branch that reads the open comments, before `store.openComments()`. So the agent gets the new `body` in the same run, and no new activity and no workflow patch are necessary.
- A failure gives a log event `{ type: 'log', level: 'warn', text: 'Comment <id> stays in Russian: <error>' }`.

### Dashboard

- `api.ts`: `translateComment(id, text)`.
- `translation.ts`: `commentBody(c, lang)` returns `bodyOriginal ?? body` for `ru`, else `body`. It has unit tests.
- `SpecReview.vue`: one small state for each form: `{ english: string | null; error: string | null }`. In the RU mode, "Add comment" calls `translateComment` and sets `english` or `error`. The form shows the fields and the buttons of R11 and R12. A change of the language or "Cancel" clears the state.
- `SpecComment.vue` gets the prop `lang` and shows `commentBody(comment, lang)` and the badge "not translated".

## Tests

- `apps/factory/test/http.test.ts`:
  - The translate endpoint with `SimTranslator` returns `[en] <text>` and saves no comment.
  - A text with `sim:translation-fail` gives 502 and an `error`. No translator gives 503. A task not in `spec_review` gives 409. An empty text gives 400.
  - `POST comments` with `bodyOriginal` saves the two texts; the task response shows `bodyOriginal` and `translated = true`.
  - `POST comments` with `translated = false` and no `bodyOriginal` gives 400. With `bodyOriginal`, it saves `translated = false`.
- `apps/factory/test/comments.test.ts`: `checkNewComment()` keeps the English `blockText` when `bodyOriginal` is given; `checkAnswers()` gives `bodyOriginal = null`, `translated = true`.
- Tests of `retryCommentTranslations()` and `collectInputs()` (with `SimTranslator` and a fake store):
  - A "not translated" comment `Привет` becomes `[en] Привет` with `translated = true`, and the agent input has the English body.
  - A "not translated" comment that contains `sim:translation-fail` stays Russian, a warn log line comes, the run continues, and the agent input has the Russian body.
  - A comment with `translated = true` does not go to the translator.
  - With no translator, nothing is called and the comments stay as they are.
  - The agent input of a comment has no `bodyOriginal`.
- `apps/factory/test/store.test.ts`: `addComment()` writes the two new values; `setCommentTranslation()` has the condition `translated = false`.
- `apps/dashboard/test/`: unit tests of `commentBody()` for the two modes and for an old comment with `bodyOriginal = null`.
- Build, lint, and all tests pass.

## Out of scope

- `ClaudeCliTranslator` and `CopilotCliTranslator` (story `cli-translators`).
- The translation of the agent replies, the spec blocks, and the questions (merged stories).
- A translation of the comments that are already saved, a change of a saved comment, and a translation of the own answers to the questions.
- A cache of the comment translations in `spec_translations`.
