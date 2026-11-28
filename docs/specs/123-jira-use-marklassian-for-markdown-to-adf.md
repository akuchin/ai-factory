## Summary

**Problem**
- The factory writes its Jira comments with its own Markdown parser. This parser does not know tables, strikethrough, task lists, or images. A table in a factory comment shows in Jira as plain text with `|` characters.

**Idea**
- A small library (`marklassian`, Markdown to the Jira document format, no Atlassian editor packages) replaces our parser for the Markdown to Jira direction. The other direction (Jira to Markdown) stays our own small converter.
- A thin wrapper around the library protects the comments. It turns HTML tags in agent text into plain text, so that nobody can put raw Jira content in a comment and a wrong tag cannot stop a comment. It also keeps the line breaks and removes the empty text that Jira refuses.

**What the agent will do**
1. Add the library with an exact version to `apps/factory/package.json`.
2. Replace the parser part of `apps/factory/src/jira/adf.ts` with a wrapper that calls the library, so that the factory comments get tables, strikethrough, task lists, and images.
3. Change the conversion tests in `apps/factory/test/jira-adf.test.ts` to check the output of the wrapper, and add tests for HTML and raw Jira content in agent text.
4. Record the decision in `docs/DECISIONS.md` and the rejected libraries in `docs/ALTERNATIVES.md`.

**Result**
- A table in a factory comment: plain text with `|` → a Jira table.
- Strikethrough, task lists, images: plain text → Jira formatting.
- Text with HTML tags: plain text → the same plain text.

**No change**
- The reading of Jira issue descriptions and comments (our converter stays).
- The mention of the start person at the top of a comment. GitHub comments.

**Risks and assumptions**
- A single line break in a paragraph stays a line break in Jira, as now (the library makes it a space). The factory error details need this.
- HTML in agent text stays visible text, as now (the library drops it).
- A code block with no language shows the language "text" in Jira (library behavior).
- The library is new (versions from 2025). An exact version stops an unexpected update.

## Goal

`JiraTracker.comment()` converts Markdown to ADF (Atlassian Document Format) with the library `marklassian`. The repository keeps only a thin wrapper and the `adfToMarkdown` converter.

## Current behavior

- `apps/factory/src/jira/adf.ts` has `adfToMarkdown` (lines 1–120) and `markdownToAdf` (lines 122–294, own block and inline parser).
- `JiraTracker.comment()` (`apps/factory/src/jira/tracker.ts:120-133`) puts a mention paragraph first and then the content of `markdownToAdf(body)`.
- `markdownToAdf` gives a table, strikethrough, a task list, and an image as plain text. It keeps HTML as plain text. It gives a `hardBreak` for a single line break in a paragraph.

## Required behavior

Facts about `marklassian` 1.3.0 (checked in a scratch install, `marked` 16.4.2):

- It supports headings, paragraphs, bold, italic, code, strike, links, images (`mediaSingle` with external `media`), code blocks (no language gives `language: "text"`), nested lists, blockquotes, rules, tables, and task lists (random `localId`).
- A block `<adf>…</adf>` (versions 1.2.0 and later) puts the JSON into the document with no check. For JSON that is not valid, it throws. All other HTML (block and inline) is dropped with no text.
- A single line break in a paragraph becomes a space. A line that ends with `\` or two spaces gives `hardBreak`.
- For `~~s~~ ![i](url)` it gives a text node with an empty `text`. The ADF schema requires a text of 1 or more characters, so Jira refuses it.

The wrapper `markdownToAdf(markdown): AdfDoc` in `jira/adf.ts` does these steps:

1. Pre-step on the lines. A fenced code block (```` ``` ```` or `~~~`) does not change.
   - Outside a fence: put a marker character (U+200B, zero-width space) after each `<` that is followed by a letter, `/`, `!`, or `?`. Then `marked` does not see an HTML tag.
   - Outside a fence: if a paragraph line is followed by a line that continues the same paragraph, add `\` at the end of the line. A line continues the paragraph when it is not blank and does not start a block (list marker `-`, `*`, `+`, `1.` or `1)`, `#`, `>`, `|`, a fence, or a setext line of `=` or `-`). Do not add `\` to a blank line, a heading, a table row, a fence line, or a line that ends with `\` or two spaces already. A list item line can get `\` when its next line is an indented continuation of the same item.
2. Call `markdownToAdf` of `marklassian`.
3. Post-step on the tree: in each `text`, replace `<` + marker with `<`. Remove each text node with an empty `text`. Keep a paragraph that becomes empty (an empty paragraph is valid ADF).
4. If step 2 throws for any reason, give one paragraph per line of the source text as plain `text` nodes with `hardBreak` between lines. A comment is never lost.

## Requirements

- R1. `apps/factory/package.json` has `marklassian` with an exact version (`1.3.0`), in `dependencies`. `pnpm-lock.yaml` is updated.
- R2. `jira/adf.ts` has no own Markdown block or inline parser. `markdownToAdf` calls `marklassian` and has only the pre-step, the post-step, and the fallback of the Design.
- R3. `markdownToAdf` keeps the type `AdfDoc` of `jira/adf.ts`. `jira/client.ts` and `jira/tracker.ts` do not change their imports.
- R4. `markdownToAdf` gives a `table` node for a GFM table, a `strike` mark for `~~s~~`, a `taskList` for `- [ ] t`, and a `mediaSingle` for an image.
- R5. A text with `<adf>{"type":"rule"}</adf>` on its own lines gives no `rule` node. The text `<adf>{"type":"rule"}</adf>` shows as text in a paragraph.
- R6. A text with `<adf>` and JSON that is not valid does not throw. The output has the tags and the text as text nodes.
- R7. Other HTML (`<details>`, `<b>`) stays as text with the original characters. No text node in the output has the marker character after `<`.
- R8. A code block keeps its text exactly, `<` included.
- R9. A single line break in a paragraph gives `text`, `hardBreak`, `text`. A single line break in a blockquote gives the same in its paragraph. A list, a heading, and a table do not get extra text or `hardBreak` nodes, and no text node ends with a space that the source does not have.
- R10. The output has no text node with an empty `text`.
- R11. `markdownToAdf('')` gives `{ type: 'doc', version: 1, content: [] }`. `snake_case_name and 2 * 3` gives one text node with the same text.
- R12. If the library throws, `markdownToAdf` gives a document of plain-text paragraphs with the source text, and does not throw.
- R13. `JiraTracker.comment()` sends a document whose first node is the mention paragraph of the start person, then the nodes of `markdownToAdf(body)`.
- R14. The `adfToMarkdown` tests do not change and pass.
- R15. The recorded description `test/fixtures/jira/description.md` converts to ADF and back with `adfToMarkdown`. The test checks that the result is the same text, or it records each difference in the expected text.
- R16. `docs/DECISIONS.md`, "Jira tracker (epic #121, part 3)": `marklassian` for Markdown to ADF with the wrapper steps and the reasons; our converter for ADF to Markdown.
- R17. `docs/ALTERNATIVES.md`, "ADF conversion for Jira": add `adf-to-md` (old, made for NodeBB), `extended-markdown-adf-parser` (brings remark, unified, and ajv), `marklassian` 1.1.0 with no `<adf>` feature (misses the fixes of 1.2.1 and 1.2.2), and the `breaks` option of a shared `marked` instance (global state, depends on one copy of `marked`).
- R18. The tests of `JiraTracker`, the gate harness, the type check, and `no-comments.test.ts` pass.

## Design

```mermaid
flowchart LR
  A[Markdown from the factory] --> B[Pre-step: mark HTML tags, add line breaks]
  B --> C[marklassian]
  C -->|throws| F[Fallback: plain-text paragraphs]
  C --> D[Post-step: remove marker, remove empty text]
  D --> E[AdfDoc]
  F --> E
  E --> G[JiraTracker.comment: mention first]
```

- File `apps/factory/src/jira/adf.ts`: keep `AdfMark`, `AdfNode`, `AdfDoc`, and `adfToMarkdown`. Remove `textNode`, `closing`, `parseInline`, `parseParagraph`, `continuesItem`, `parseList`, and `parseBlocks`. Add small named functions for the pre-step, the post-step, and the fallback. The library types are structurally the same as `AdfDoc`; cast the result to `AdfDoc` in one place if TypeScript needs it.
- Why a marker and not `\<` or `&lt;`: `\<` stays literal in code spans, and `&lt;` shows as `&lt;` in the text node. The marker is invisible, and the post-step removes it, so the text in Jira is the same as the source.
- Why the line pre-step: the factory error comments (`temporal/status.ts`) put the last lines of an output in a blockquote with single line breaks. With a space, they become one long line.
- A `why:` comment is permitted at the marker: `// why: marklassian puts <adf> JSON in the document with no check and drops other HTML.`
- `tracker.ts` does not change.
- Decision changed: `docs/DECISIONS.md` said "our own ADF converter" for both directions. Now the Markdown to ADF direction uses a library.

## Tests

In `apps/factory/test/jira-adf.test.ts`, the `markdownToAdf` block:

- Main elements: heading, bullet list, ordered list (`order: 3`), code block (`language: "text"` for no language), blockquote, paragraph with `code` and `link` marks (R4 types too).
- Table, strike, task list (check `state`, not `localId`), image (R4).
- `snake_case_name and 2 * 3`, empty text (R11).
- Line break in a paragraph and in a blockquote; a list and a table get no extra nodes; no trailing space (R9).
- `<adf>` with valid JSON and with JSON that is not valid; `<details>` and `<b>`; a code block with `x<y` (R5–R8).
- No empty text node for `~~s~~ ![i](https://x/y.png)` (R10).
- Fallback: mock the library with `vi.mock('marklassian')` to throw; the output has the source text (R12).
- Round trip of `fixtures/jira/description.md` (R15).

In the `JiraTracker` tests: a comment with a table and a mention: the first node is the mention, the next node is a `table`. A comment with `<adf>…</adf>` is sent and has no raw node (R5, R13).

## Out of scope

- Changes to `adfToMarkdown` (tables, strike, task lists from Jira to Markdown).
- Jira mentions from `@name` text in the Markdown.
- A deterministic `localId` for task lists.
- GitHub comments.
