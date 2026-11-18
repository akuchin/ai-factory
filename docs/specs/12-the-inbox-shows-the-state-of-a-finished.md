## Summary

**Problem**
- In the Inbox view, the "Done" table shows a free-text "Note" column, not the state of the task. The user must read the note to know if the PR is merged, closed, open, or cancelled.
- The state badge is in the task cell for some rows only (epics, cancelled tasks), so the rows do not look the same.

**Idea**
- The "Done" table gets the same "State" column as the Table view, and the "Note" column goes away.
- Most notes only repeat the state ("The PR is merged."). The dashboard keeps a short list of these standard texts. When the note is a different text, it has useful data, so the dashboard shows a small info mark next to the badge, and the full note as a hover text.

**What the agent will do**
1. Add a small function in `apps/dashboard/src/format.ts` that gives the note to show for a state, or nothing when the note is a standard text for that state.
2. Replace the "Note" column with a "State" column in the "Done" table of `apps/dashboard/src/views/BoardView.vue`, with the state badge, the info mark, and the hover text.
3. Remove the state badge and the "cancelled" badge from the task cell of that table.
4. Add tests for the new function in `apps/dashboard/test/format.test.ts`.
5. Update the "Done" text of the board in `docs/DECISIONS.md`.

**Result**
- Before: "Done" shows a note text and no state column → after: "Done" shows the same state badge as the Table view, and an info mark with a hover text only when the note tells more than the state.

**No change**
- The factory and the notes that it writes. The task page and its history still show all notes.
- The Table view, the "Needs you" and "In progress" sections.

**Risks and assumptions**
- The standard texts are copied from the factory. If the factory changes them, the dashboard shows an info mark with a text that only repeats the state. This is not harmful.
- The hover text is the browser tooltip. It does not show on a touch screen.

## Goal

The "Done" table of the Inbox view shows the state of each task in the same way as the Table view. The note is visible only when it gives data that the state does not show.

## Current behavior

- `apps/dashboard/src/views/BoardView.vue`, "Done" section (about lines 320-372): the table has the columns Task, Pull request, Note, Run time, Cost, Finished. The "Note" cell shows `t.note` as plain text (class `note-cell`).
- The task cell shows `<StateBadge>` only for an epic row, and a plain `cancelled` badge for a cancelled task. A usual task has no state badge.
- The Table view shows `<StateBadge :state="t.state" />` in its "State" column (about line 435).
- `apps/factory/src/temporal/workflows.ts` writes these notes that only repeat the state:
  - `merged`: "The PR is merged." (line 405)
  - `pr_ready`: "The PR is open again." (line 420)
  - `cancelled`: "Cancelled by a person." (line 441)
- Notes with more data:
  - `pr_closed`: "The PR is closed with no merge. To continue, reopen it in N days and select "Request changes"." (workflows.ts:410)
  - An epic: "Final PR #12, #13." and "No final PR: the epic branch has no new commits." (`apps/factory/src/temporal/epic.ts`:335, 361)
  - A story: "The factory merged the story into <branch> with no PR." (epic.ts:212)
  - `pr_ready`: "PR #N. Open findings: ... Review notes: ..." (`apps/factory/src/temporal/pull-request.ts`:320)

## Required behavior

- The "Done" table has the columns Task, Pull request, State, Run time, Cost, Finished.
- The "State" cell shows `StateBadge` for the task state, for each row: a usual task, an epic, a story, and a cancelled task.
- When the note is not empty and is not the standard note of the task state, the cell shows an info mark next to the badge. The badge and the mark have the full note as a tooltip (`title`).
- When the note is empty, absent, or equal to the standard note of the state, the cell has no info mark and no tooltip.
- The task cell has no `StateBadge` and no `cancelled` badge. The epic mark (`epic-mark`), `EpicSummary` (for example `epic · 3/3 merged`), and the `label removed` badge stay.

## Requirements

- R1. The header row of the "Done" table has exactly the cells Task, Pull request, State, Run time, Cost, Finished, in this sequence. There is no "Note" header.
- R2. The "State" cell of each "Done" row contains `<StateBadge :state="t.state" />`, the same component and props as the Table view.
- R3. The task cell of the "Done" table contains no `StateBadge` and no `cancelled` badge. `epic-mark`, `EpicSummary`, and `label removed` stay as now.
- R4. `apps/dashboard/src/format.ts` exports `stateNote(state: TaskState, note: string | null): string | null`. It returns `null` when the note is `null`, empty or only spaces after trim, or equal (after trim) to the standard note of the state. Otherwise it returns the trimmed note.
- R5. The standard notes are: `merged` → "The PR is merged.", `pr_ready` → "The PR is open again.", `cancelled` → "Cancelled by a person.". Other states have no standard note.
- R6. A standard note of one state does not hide the note of a different state. Example: `stateNote('pr_ready', 'The PR is merged.')` returns "The PR is merged.".
- R7. When `stateNote(t.state, t.note)` is not `null`, the "State" cell shows an info mark after the badge, and the badge and the mark have the note as `title`. The mark has an `aria-label` with the note, so a screen reader can read it.
- R8. When `stateNote(t.state, t.note)` is `null`, the "State" cell has no info mark and no `title`.
- R9. The `note-cell` CSS rule is removed if no element uses it.
- R10. The "Done" bullet of the board in `docs/DECISIONS.md` tells that the table shows the state and an info mark with the note when the note has more data than the state.
- R11. `pnpm` type check and the dashboard tests pass.

## Design

```mermaid
flowchart LR
  N[task note and state] --> F{stateNote}
  F -->|null| B[StateBadge only]
  F -->|text| M[StateBadge + info mark, title = note]
```

`format.ts`:

```ts
const STANDARD_NOTES: Partial<Record<TaskState, string>> = {
  merged: 'The PR is merged.',
  pr_ready: 'The PR is open again.',
  cancelled: 'Cancelled by a person.',
};

export function stateNote(state: TaskState, note: string | null): string | null {
  const text = note?.trim();
  if (!text || text === STANDARD_NOTES[state]) return null;
  return text;
}
```

Add a comment on `STANDARD_NOTES` that the texts are copies of the notes in `apps/factory/src/temporal/workflows.ts`. This tells a reader why the list exists and where to change it. Import `TaskState` from `@ai-factory/shared`.

`BoardView.vue`, "Done" row:

```vue
<td>
  <span class="state-cell" :title="stateNote(t.state, t.note) ?? undefined">
    <StateBadge :state="t.state" />
    <span
      v-if="stateNote(t.state, t.note)"
      class="info-mark"
      :aria-label="stateNote(t.state, t.note)!"
    >ⓘ</span>
  </span>
</td>
```

- The `title` is on the wrapper, so the badge and the mark share one tooltip. `StateBadge` does not change.
- The implementer can compute `stateNote` once per row (for example in `finishedRows`) instead of three calls in the template.
- `.info-mark`: small, muted color (`var(--muted)` or the color of `.sub`), `cursor: help`, a small left margin. Put it in the scoped style of `BoardView.vue`.
- Remove `<StateBadge v-if="epic" ...>` and `<span v-if="t.state === 'cancelled'" class="badge">cancelled</span>` from the task cell.
- Remove the `.note-cell` style.

## Tests

In `apps/dashboard/test/format.test.ts`, `describe('stateNote')`:

- `stateNote('merged', 'The PR is merged.')` → `null`.
- `stateNote('cancelled', 'Cancelled by a person.')` → `null`.
- `stateNote('pr_ready', 'The PR is open again.')` → `null`.
- `stateNote('merged', null)` → `null`; `stateNote('merged', '  ')` → `null`.
- `stateNote('merged', ' The PR is merged. ')` → `null`.
- `stateNote('pr_closed', 'The PR is closed with no merge. To continue, reopen it in 7 days and select "Request changes".')` → the same text.
- `stateNote('merged', 'Final PR #12, #13.')` → the same text.
- `stateNote('merged', 'The factory merged the story into epic/5 with no PR.')` → the same text.
- `stateNote('pr_ready', 'The PR is merged.')` → "The PR is merged." (R6).

Run the dashboard type check (`vue-tsc`) and `vitest` of the dashboard. The view has no component tests now; R1-R3 and R7-R8 are checked by a review of the template and in the running dashboard with the simulated agent.

## Out of scope

- A change of the notes in the factory, or a new field for the note kind.
- The Table view, the task page, and the "Needs you" and "In progress" sections.
- A custom tooltip component. The browser `title` is enough.
