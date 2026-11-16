## Summary

**Problem**
- The task page always shows the full spec. After the review the spec is long, and the person must scroll far to get to the runs and the log.

**Idea**
- Outside the review, the page shows only the start of the spec: whole parts (headings, paragraphs, list items, diagrams) until they reach 15 lines of text. A part is never cut, so a diagram always renders. A fade and a **More...** button show that more text is there; **Less** collapses it again.

**What the agent will do**
1. Add a shared function in `packages/shared/src/blocks.ts` that selects the first parts of a spec up to 15 lines, so the rule is in one place and has a unit test in `apps/factory/test/`.
2. Change the spec card `apps/dashboard/src/components/SpecReview.vue`: show the short spec outside the review, add the fade and the buttons, and collapse again when the person selects another spec version.
3. In the same file, give each part and each comment a link target, and show the full spec when the page address points to one of them.

**Result**
- A finished task: a spec of many screens above the runs → about 15 lines and **More...**. In the review: no change.

**No change**
- The review, the comments, the version tabs, the "Changes" view, the saved and committed spec, and the server.

**Risks and assumptions**
- The links from the PR and the issue point to the spec card, not to one part, so outside the review they open the short spec.
- A spec whose first part is longer than 15 lines shows this one part in full.

## Goal

The task page shows the runs and the log near the top when the spec is not under review. The person can still read the full spec with one click.

## Current behavior

- `TaskView.vue` shows `SpecReview` for each task that has a spec version, or that is in the state `spec_running`.
- `SpecReview.vue` renders all blocks of the selected version in the "Document" view. `blocks` is `splitBlocks(current.content)` from `packages/shared/src/blocks.ts`.
- `reviewing` is true when `task.state === 'spec_review'` and the latest version is selected.
- The blocks and the comments have no HTML `id`. The only link into the spec is `#spec`, the ID of the card. The board and the issue comment use it for `spec_review`. The PR description uses it as the spec history link.

## Required behavior

- In the review (`reviewing` is true), the page shows the full spec, as now.
- In all other cases (other states, or an older version in the state `spec_review`), the "Document" view shows a short spec: the first blocks until their total is 15 lines or more.
- If all blocks are already in the short spec, the page shows the full spec and no button.
- Under a short spec, a **More...** button shows the full spec. Under an expanded spec, a **Less** button shows the short spec again.
- A short spec has a fade at the bottom of the last shown block.
- The expanded state stays while the page is open, also when the task data reloads.
- A selection of another version collapses the spec again. This includes the automatic switch to a new latest version.
- If the URL hash points to a block or a comment of the spec, the page shows the full spec and scrolls to the target.

```mermaid
stateDiagram-v2
    [*] --> Full: reviewing
    [*] --> Short: not reviewing and spec is longer than 15 lines
    [*] --> Full: not reviewing and spec has 15 lines or less (no button)
    Short --> Expanded: More...
    Expanded --> Short: Less
    Expanded --> Short: other version selected
    Short --> Expanded: URL hash points to a block or a comment
```

## Requirements

- R1. `packages/shared/src/blocks.ts` exports `SPEC_PREVIEW_LINES = 15` and `previewBlockCount(blocks: SpecBlock[], maxLines = SPEC_PREVIEW_LINES): number`.
- R2. The line count of a block is the count of lines in `block.text` (`text.split('\n').length`). The function counts only the Markdown source, not the lines on the screen.
- R3. `previewBlockCount` adds the blocks in sequence and returns the count of blocks at the first point where the total is `maxLines` or more. If the total of all blocks is less than or equal to `maxLines`, it returns `blocks.length`. For an empty list it returns 0.
- R4. The function never cuts a block. If the first block has more than `maxLines` lines, the result is 1.
- R5. In `SpecReview.vue`, a computed `collapsible` is true when `reviewing` is false and `previewBlockCount(blocks) < blocks.length`.
- R6. When `collapsible` is true and `expanded` is false, the "Document" view renders only the first `previewBlockCount(blocks)` blocks, with their comments. When `collapsible` is false, or `expanded` is true, it renders all blocks.
- R7. When `collapsible` is true, the view shows a button under the blocks. Its text is `More...` when the spec is short and `Less` when it is expanded. A click toggles `expanded`. When `collapsible` is false, no button shows.
- R8. When the spec is short, the last shown block has a fade to transparent at the bottom (CSS `mask-image` with a linear gradient on the last block, class `fade`). An expanded or full spec has no fade.
- R9. `expanded` is a `ref(false)` in `SpecReview.vue`. A reload of the task data (event `changed`, SSE update) does not reset it. A change of `selected` sets it to false.
- R10. Each block element has `id="block-<block id>"`. Each comment in the blocks and in the general comments has `id="comment-<comment id>"`. Each item of the replies list has `id="reply-<comment id>"`, so the IDs on the page are unique.
- R11. When the route hash starts with `#block-`, `#comment-`, or `#reply-` (at mount and at each change of the hash), `expanded` becomes true. After the next render, the page scrolls the element with this ID into view, if it exists.
- R12. The hash `#spec` alone does not expand the spec.
- R13. In the state `spec_review` with the latest version, the page shows all blocks, the 💬 buttons, and no **More...** button, as now.
- R14. The "Changes" view, the general comments section, the replies section, the version tabs, and the approve and request changes buttons work as now.
- R15. `pnpm -r typecheck` and `pnpm -r test` pass.

## Design

Shared function in `packages/shared/src/blocks.ts`:

```ts
/** The count of lines of the short spec outside the review. */
export const SPEC_PREVIEW_LINES = 15;

/** The count of the first blocks that the short spec shows. A block is never cut. */
export function previewBlockCount(blocks: SpecBlock[], maxLines = SPEC_PREVIEW_LINES): number {
  let total = 0;
  for (let i = 0; i < blocks.length; i++) {
    total += blocks[i]!.text.split('\n').length;
    if (total >= maxLines) return i + 1;
  }
  return blocks.length;
}
```

Note: if the total reaches exactly `maxLines` at the last block, the result is `blocks.length`, so no button shows. This is the case "15 lines or less".

Changes in `apps/dashboard/src/components/SpecReview.vue`:

- Import `previewBlockCount` from `@ai-factory/shared` and `useRoute` from `vue-router`, and `nextTick`, `onMounted` from `vue`.
- New state: `const expanded = ref(false);` and `watch(selected, () => { expanded.value = false; });`.
- New computed values:
  - `previewCount = computed(() => previewBlockCount(blocks.value))`.
  - `collapsible = computed(() => !reviewing.value && previewCount.value < blocks.value.length)`.
  - `shownBlocks = computed(() => (collapsible.value && !expanded.value ? blocks.value.slice(0, previewCount.value) : blocks.value))`.
- The block loop uses `shownBlocks` in place of `blocks`. The loop index gives the class `fade` to the last block when `collapsible && !expanded`.
- Under the loop: `<button v-if="collapsible" class="small-btn more" @click="expanded = !expanded">{{ expanded ? 'Less' : 'More...' }}</button>`.
- Anchors: `:id="`block-${b.id}`"` on `.block`, `:id="`comment-${c.id}`"` on each comment in the blocks and in the general comments, `:id="`reply-${c.id}`"` on each comment in the replies list.
- Hash: a function `openFromHash(hash)` sets `expanded` to true when the hash matches `/^#(block|comment|reply)-/`. Then `await nextTick()` and `document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'center' })`. Call it in `onMounted` and in `watch(() => route.hash, ...)`. A hash on an older version can point to no element. Then the page only expands.
- CSS: `.block.fade { -webkit-mask-image: linear-gradient(to bottom, #000 40%, transparent); mask-image: linear-gradient(to bottom, #000 40%, transparent); }` and `.more { align-self: flex-start; margin-top: 4px; }`.

The setting 15 is a constant in the shared package, not a pipeline setting. It does not change `docs/PIPELINE.md`. The spec does not change a decision in `docs/DECISIONS.md`. Add one line to "Spec format and view" in `docs/DECISIONS.md`: outside the review, the task page shows the first blocks up to 15 lines with **More...**, and the review shows the full spec. Add to `docs/ALTERNATIVES.md`: a cut by the screen height with CSS `max-height`. Not selected: it cuts a diagram in the middle, and the line count of the issue is the Markdown source.

## Tests

New file `apps/factory/test/blocks.test.ts` (vitest; the factory tests already import `@ai-factory/shared`):

- T1 (R3). An empty list gives 0.
- T2 (R3). A spec of 10 lines in 5 blocks gives `blocks.length`.
- T3 (R3, note). A spec with exactly 15 lines of block text gives `blocks.length`.
- T4 (R3). A spec of 30 one-line paragraphs gives 15.
- T5 (R4). A spec that starts with a 20-line Mermaid block gives 1. The returned block has the kind `mermaid` and its full text ends with the closing fence.
- T6 (R4). A spec of 12 lines of headings and paragraphs, then a 10-line code block, then more text: the result includes the code block in full (the total is 22 at this block).
- T7 (R2). The blank lines between blocks do not count: 20 one-line paragraphs separated by blank lines give 15.
- T8 (R1). `previewBlockCount(blocks, 3)` uses the given limit.

Manual check in the dashboard with the simulated agent (`README.md`):

- M1 (R13). A task in `spec_review`: the full spec, the 💬 buttons, no **More...**.
- M2 (R6, R7, R8). The same task after the approval, in `coding` or `pr_ready`: about 15 lines, a fade, **More...**. A click shows all and **Less**. A click on **Less** collapses.
- M3 (R9). Expand, then wait for a live update of the task: the spec stays expanded. Click another version tab: the spec is short.
- M4 (R11, R12). Open `/tasks/<id>#comment-<id>`: the spec is full and the comment is on the screen. Open `/tasks/<id>#spec`: the spec is short.
- M5 (R14). The "Changes" view shows the full diff.

`pnpm -r typecheck` and `pnpm -r test` pass (R15).

## Out of scope

- A collapse of the "Changes" view (the diff).
- A setting for the line count in the pipeline or in the factory settings.
- New links to blocks or comments from GitHub (the issue comment and the PR description keep `#spec`).
- A remember of the expanded state after a reload of the page.
- A dashboard test runner and component tests.
