## Summary

- Problem: a person can comment only on one block of the spec. To give a general remark ("the scope is too wide"), the person must pick a block that does not fit.
- Solution: add a text field to the spec review panel. The field adds one general comment on the whole spec. No block selection is needed.
- A general comment is a normal spec comment with an empty block. It has the same states (open, answered, resolved), the same "Request changes" flow, and the same reply from the agent.
- Main changes: the comment API accepts a comment without `blockId`; the dashboard `SpecReview.vue` gets the field; the agent prompt tells the agent that a comment without block text is about the whole spec.
- No database migration. The existing columns `block_id` and `block_text` keep an empty string for a general comment.
- This changes a rule in `docs/DECISIONS.md`: today each comment belongs to a block. The new rule: a comment belongs to a block or to the whole spec.
- Not changed: block comments, the approval flow, the spec versions, the GitHub integration.
- Assumption: one field and one comment at a time is enough. A person can add more comments one after another.

## Goal

A person can give simple feedback on the spec without a block. The person types the text in one field and sends it.

## Current behavior

- `POST /api/tasks/:id/comments` (`apps/factory/src/http/server.ts`) needs `version`, `blockId`, and `body`. It returns 400 if `blockId` is empty. It looks up the block and saves the block text.
- `SpecReview.vue` shows the 💬 button for each block. It has no other way to add a comment.
- `spec_comments.block_id` and `block_text` are `text not null`.
- `SpecCommentDto.blockId` is a string. The dashboard shows comments under their block. It shows the agent replies in the "Replies" list, with a quote of the block text.
- The agent gets `comments.json` with the block text of each comment. The prompt in `apps/factory/src/agent/prompts.ts` says that each comment has a block text.

## Required behavior

The review panel shows a field "Comment on the whole spec" and the button "Add comment". The panel shows it only when the task is in `spec_review` and the selected version is the latest. A general comment is saved for the selected version. It appears in a list "General comments" above the blocks. It has the same buttons as a block comment: Remove (when open) and Resolve (when answered). "Request changes" sends it to the agent with the other open comments. The agent replies to it. The reply shows in the same way as other replies.

## Requirements

- R1. `POST /api/tasks/:id/comments` accepts a body without `blockId`, or with an empty `blockId`. It then saves a general comment with `block_id = ''` and `block_text = ''`.
- R2. A general comment needs a non-empty text after trim. If the text is empty, the API returns 400.
- R3. A request with a non-empty `blockId` that does not exist in the version still returns 400. The behavior for block comments does not change.
- R4. The API still returns 409 when the task is not in `spec_review`, and 400 when the version does not exist. The text limit of 10000 characters applies.
- R5. The dashboard shows the field and the button only when the task is in `spec_review` and the latest version is selected. The button is disabled while the text is empty or a request runs. After success the field is empty.
- R6. The dashboard shows general comments (empty `blockId`) in a group "General comments" above the blocks. It does not show them under a block. A general comment on an older version shows in the list for that version.
- R7. A general comment can be removed (state `open`, not sent) and resolved (state `answered`), with the existing endpoints.
- R8. "Request changes" counts general comments in the open count and sends them in `comments.json`, with `blockText` empty.
- R9. The agent prompt states: a comment with an empty `blockText` is about the whole spec. The agent changes the spec for it and writes a reply, as for other comments. The text of the generated prompt for the spec step contains this statement.
- R10. In the "Replies" list, the quote line for a general comment shows the text "General comment" in place of the block text.
- R11. The `docs/DECISIONS.md` section "Spec comments" (and "Comment rules") states that a comment belongs to a block or to the whole spec. `docs/ARCHITECTURE.md` states the same in its "Spec comments" section.

## Design

```mermaid
flowchart LR
    A[Field in SpecReview.vue] -->|POST comments, no blockId| B[server.ts]
    B -->|block_id empty, block_text empty| C[(spec_comments)]
    C -->|Request changes| D[comments.json]
    D --> E[Spec agent]
    E -->|replies.json| C
```

- Server: in the comments route, if `blockId` is missing or not a string, use `''`. If `blockId` is empty, skip the block lookup and save `blockText: ''`. Keep the other checks. Change the error text to "Write the comment text."
- No migration. An empty string is the marker. The columns stay `not null`. `SpecCommentDto` does not change. Add a short doc comment that an empty `blockId` means the whole spec.
- Shared: add a helper constant or function (for example `isGeneralComment(c)`) in `packages/shared/src/api.ts`, used by the dashboard.
- Dashboard: `SpecReview.vue` gets a second draft ref (`generalDraft`) and a function that calls `api.addComment` with `blockId: ''`. `api.ts` already allows a string. The "General comments" group uses the same comment markup as block comments (move it to a small shared template part or repeat it). `quoteOf` returns "General comment" when `blockText` is empty.
- Agent: in `prompts.ts`, add one line to the spec-step input description and rules (R9). `activities.ts` needs no change because it already passes `blockText`.
- Docs: update the two docs of R11. Record the decision in `docs/DECISIONS.md`. The pipeline settings do not change, so `docs/PIPELINE.md` does not change.
- Alternative not selected: a new table or a nullable column for the general comment. It needs a migration and gives no gain.

## Tests

- Server test (new, in `apps/factory/test`, with the existing test style and store): a comment without `blockId` is saved with empty block fields (R1); an empty text returns 400 (R2); an unknown `blockId` returns 400 (R3); a wrong state returns 409 (R4).
- Prompt test: the spec-step prompt with comments contains the whole-spec statement (R9).
- Store/flow test: a general comment goes into the `comments` input of a revise run with an empty `blockText`, and it gets a reply and the state `answered` (R8, R7).
- Dashboard: run the type check (`vue-tsc`, as in the project scripts) and the build. Check by hand: the field shows only in review of the latest version (R5), the group of general comments (R6), the quote text (R10).
- Run the existing test suite. All tests must pass.

## Out of scope

- Replies from a person to a comment (threads).
- Edit of a comment after it is saved.
- Comments on the issue in GitHub. The factory still does not copy spec comments to GitHub.
- A comment on a selected text range or on a line.
- Changes to the approval flow, the spec versions, or the database schema.
