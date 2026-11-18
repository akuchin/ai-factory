## Summary

**Problem**
- In the board tables, the titles do not align. The epic title moves right because of the expand button. The story titles are to the left of the epic title, and not one level deeper.
- Each story row repeats the issue number of the epic and an "epic" mark. Below an open epic, this is noise.

**Idea**
- The first cell of each row gets a narrow fixed column at the left. The expand button of an epic sits in this column, and the column stays empty for a usual task. Thus all top-level titles start at the same position.
- A story row is one step deeper and has a vertical line at its left, as a tree. It shows only its short story name. The epic row shows its progress in one small label.

**What the agent will do**
1. Change the first cell of the "Table" view and of the "Done" table in `apps/dashboard/src/views/BoardView.vue` to a fixed left column and a content column, with an indent and a tree line for the stories.
2. Remove the float from the expand button in `apps/dashboard/src/components/EpicToggle.vue`, so that it stays in the left column.
3. Change `apps/dashboard/src/components/EpicSummary.vue` to one label "epic · 3/5 merged · 1 need you", shown on open and on closed epics.
4. Add two small text helpers to `apps/dashboard/src/epic.ts` (the story label and the progress label), with unit tests.
5. Update the dashboard part of the epic design in `docs/DECISIONS.md`.

**Result**
- Before: the epic title is shifted right, the stories are shifted left, and each story repeats `repo#31` and `epic #31 · key`. → After: all top-level titles align, the stories are one level deeper with a tree line, and each story shows only its key.
- Before: the progress shows only on a closed epic. → After: the progress label shows on open and closed epics.

**No change**
- The "Needs you" cards and the "In progress" lanes keep the mark `epic #N · key`.
- The grouping, the sort order, the filters, and the saved open or closed state of the epics.

**Risks and assumptions**
- This changes one decision: the progress shows also on an open epic, not only on a closed one.
- A story with an unknown epic stays a top-level row with its usual issue number and its mark, because it has no epic row above it.
- The Done table keeps its state badge on the epic row; only the "epic" badge and the separate progress line go into the new label.

## Goal

The task column of the board tables shows a clear tree: top-level rows align, stories are one level deeper, and the story rows show no data that the epic row already shows.

## Current behavior

- `EpicToggle.vue` has `float: left`, `min-width: 32px`, and negative margins. Only the epic row has it, so only the epic title moves right.
- `BoardView.vue` sets `.story-row td:first-child { padding-left: 14px }`. The usual cell padding is 10px (`style.css`), so the story moves only 4px, which is less than the 32px shift of the epic title. The story title is to the left of the epic title.
- The "Table" view shows `{{ t.repo }}#{{ t.issueNumber }}` for each row. The "Done" table shows `#{{ t.issueNumber }}`. A story has the issue number of its epic, so it repeats the epic data.
- Each row with `epicMark(t)` shows a badge: `epic` for an epic, `epic #N · <key>` for a story.
- `EpicSummary` shows `3/5 merged · N need you` as a separate line, only when the epic is closed.

## Required behavior

- The first cell of each row in the "Table" view and the "Done" table has a grid with two columns: a gutter of 20px and the content.
- The chevron of an epic is in the gutter. For a task row, the gutter is empty. The titles of all top-level rows start at the same x position.
- The content of a story row (a story under an expanded epic) starts 20px to the right of the content of the epic row. A vertical line of 2px in the accent color (`--accent`) is at the left of the story content. The lines of adjacent stories of one epic join into one line.
- A story row shows its story key in the place of `repo#issue` (Table) or `#issue` (Done). It does not show the mark `epic #N · <key>`.
- The epic row shows one chip `epic · M/T merged`, and `· N need you` when N > 0, in the place of the `epic` badge and the summary line. The chip shows when the epic is open and when it is closed.
- A story with an unknown epic (a top-level row) shows as before: `repo#issue` and the mark `epic #N · <key>`.

## Requirements

- R1. In the "Table" view and the "Done" table, the first cell of each row is a grid `20px 1fr`. The title of a task row and the title of an epic row start at the same x position.
- R2. `EpicToggle.vue` has no `float`. The chevron is in the gutter column. Its click area is at least 24×24px. It keeps `aria-expanded` and `aria-label`, and the click still hides and shows the stories and stores the state in `localStorage`.
- R3. The content of a story row starts 20px to the right of the content of its epic row.
- R4. A story row has a 2px vertical line in `--accent` at the left of its content. The line goes from the top to the bottom of the cell, so the lines of adjacent story rows join.
- R5. A story row shows `storyLabel(t)` (the story key) in the place of the repository and issue number, and shows no `epic-mark` badge.
- R6. The epic row shows one chip with the text from `epicChip(epicSummary(all))`: `epic · M/T merged`, and `· N need you` when N > 0. The `need you` part keeps the warn color. The chip shows for open and closed epics. The epic row shows no separate `epic` badge and no separate summary line.
- R7. A top-level task row of kind `story` (unknown epic) keeps `repo#issue` and the mark `epic #N · <key>`.
- R8. The "Needs you" cards and the "In progress" lanes do not change. They keep `epicMark()`.
- R9. At a width of 375px, the board tables scroll horizontally as before, and the gutter, the indent, and the tree line keep their sizes.
- R10. The existing tests in `apps/dashboard/test/epic-groups.test.ts` and `epic.test.ts` pass. New unit tests cover `storyLabel` and `epicChip`.

## Design

```mermaid
flowchart LR
  L["Line: task, epic, or story"] --> C["first cell: grid 20px + content"]
  C -->|task| G0["empty gutter, title"]
  C -->|epic| G1["chevron in gutter, title, chip"]
  C -->|story| G2["empty gutter, 20px indent with tree line, story key + title"]
```

`apps/dashboard/src/epic.ts`:

- `storyLabel(t: Pick<TaskDto, 'storyKey'>): string` returns `t.storyKey`. A function keeps the label in one place and makes it testable.
- `epicChip(s: { merged: number; total: number; needYou: number }): { text: string; needYou: string | null }`. `text` is `epic · 3/5 merged`. `needYou` is `1 need you` when `needYou > 0`, else `null`.

`apps/dashboard/src/components/EpicSummary.vue`: render one `<span class="badge epic-chip">` with `text` and, when present, ` · <b class="warn-text">{{ needYou }}</b>`. The class `epic-chip` is defined only in this component (the source test forbids one class in two `.vue` files). `warn-text` stays in `BoardView.vue` and is not defined again.

`apps/dashboard/src/components/EpicToggle.vue`: remove `float` and the negative margins. Use `width: 24px; height: 24px; margin-left: -2px` (the button is wider than the 20px gutter by 4px and centered on it), `display: inline-flex`, `align-items: center`, `justify-content: center`.

`apps/dashboard/src/views/BoardView.vue`, in both tables:

```html
<td :class="['task-cell', { 'story-cell': story }]">
  <div class="tree">
    <span class="gutter"><EpicToggle v-if="epic" ... /></span>
    <div class="tree-body">
      <RouterLink ...>
        <span class="mono sub">{{ story ? storyLabel(t) : `${t.repo}#${t.issueNumber}` }}</span>
        ...
      </RouterLink>
      <span v-if="!epic && !story && epicMark(t)" class="badge epic-mark">{{ epicMark(t) }}</span>
      <EpicSummary v-if="epic" :all="epic.all" />
      ...
    </div>
  </div>
</td>
```

- The Done table uses `#${t.issueNumber}` in the place of `repo#issue` for a non-story row, as now. It keeps the `StateBadge` of the epic row, the `cancelled` badge, and the `label removed` badge.
- CSS: `.tree { display: grid; grid-template-columns: 20px 1fr; align-items: start; }`. `.story-cell { position: relative; }`. `.story-cell .tree-body { margin-left: 20px; }` gives the indent of R3.
- The tree line is `.story-cell::before { content: ''; position: absolute; top: 0; bottom: 0; left: 39px; width: 2px; background: var(--accent); }`. 39px is the cell padding (10px), the gutter (20px), and 9px into the indent, so the line stands in the indent just left of the story content. Because it touches the top and the bottom of the cell, the lines of adjacent stories join. The agent can tune `left`, but the content start stays as R3 tells.
- Remove `.story-row td:first-child { padding-left: 14px }`. Keep the class `story-row` on the `<tr>` if other CSS uses it, else remove it.
- `.task-cell .cell-title` keeps `flex-direction: column` in the Table view.

`docs/DECISIONS.md`, section "Epics" → "Dashboard": write that the first cell has a 20px gutter for the chevron, that a story row under its epic shows its key and no mark, and that the progress shows in one chip on open and closed epics.

## Tests

- `apps/dashboard/test/epic.test.ts`:
  - `storyLabel({ storyKey: 'recent-projects' })` is `recent-projects`.
  - `epicChip({ merged: 3, total: 3, needYou: 0 })` gives `{ text: 'epic · 3/3 merged', needYou: null }`.
  - `epicChip({ merged: 1, total: 4, needYou: 2 })` gives `{ text: 'epic · 1/4 merged', needYou: '2 need you' }`.
  - The `epicMark` test stays.
- `apps/dashboard/test/sources.test.ts`: add a check that `EpicToggle.vue` contains no `float`.
- The existing tests in `epic-groups.test.ts` pass with no change.
- `pnpm` type check, Biome lint, and the dashboard build pass.
- Manual check with the simulated agent (an epic with stories): the titles align, the tree line shows, the chevron works and the state stays after a reload, and the board works at 375px.

## Out of scope

- The "Needs you" cards, the "In progress" lanes, and the epic page.
- The grouping, the sort, the filters, and the open state logic in `epic.ts`.
- Nested epics (more than one tree level).
