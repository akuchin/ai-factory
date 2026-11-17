## Summary

**Problem**
- Each of the 12 task states puts its own label on the GitHub issue. Each fast step change adds two events to the issue timeline, and a person cannot see quickly if the task needs them.

**Idea**
- The factory keeps all 12 states inside, but it shows only 5 labels on GitHub: working, needs you, failed, PR ready, done. Many states share one label, and the factory sends no request to GitHub when the label stays the same. Thus the fast steps make no timeline events.
- The factory knows only the 5 new labels. The repository owner removes the old labels by hand, so the code has no list of old labels.

**What the agent will do**
1. Change the label and the color of each state in `packages/shared/src/states.ts` to one of the 5 new labels.
2. Remove the list of old labels and its use from `apps/factory/src/github/github.ts`, so that the factory removes only the current status labels.
3. Change the tests in `apps/factory/test/text.test.ts`: test the new labels and the change from one new label to another, not the removal of an old label.
4. Update the table of states and labels and the new decision in `docs/DECISIONS.md`, and record "one label for each state" and "the factory removes the old labels" as not selected in `docs/ALTERNATIVES.md`.

**Result**
- Before: `factory-queued` → `factory-spec` → `factory-coding` → `factory-review` on the issue, with two timeline events for each change. After: one `factory-working` label for all these steps, and `factory-needs-you` when a person must act.

**No change**
- The 12 task states in the workflow, the database, the dashboard board, and the status comments on the issue. The start label `factory`.

**Risks and assumptions**
- Change from the approved spec, for the PR review: the factory does not remove the old labels. The reviewer removes them by hand. Thus the issue requirement "also removes the old labels" is dropped.
- Until a person removes it, an issue of a task that started before the change can show an old label next to a new one.
- A label that already exists in a repository keeps its old color. The factory sets the color only when it creates a label.

## Goal

The status label on an issue tells a person what they must do, not the step of the task. The issue timeline gets fewer label events.

## Current behavior

- `TASK_STATE_INFO` in `packages/shared/src/states.ts` gives each of the 12 states its own label (`factory-queued`, `factory-spec`, `factory-spec-review`, `factory-coding`, `factory-review`, `factory-needs-spec-change`, `factory-pr-ready`, `factory-pr-closed`, `factory-merged`, `factory-stopped`, `factory-failed`, `factory-cancelled`). All colors are `c5def5`, except `pr_ready` (`0e8a16`), `merged` (`6f42c1`), and `failed` (`d73a4a`).
- `STATUS_LABELS` in `apps/factory/src/github/github.ts` is the set of the labels in `TASK_STATE_INFO`. `setStatusLabel` removes from the issue each label in `STATUS_LABELS` other than the new label, then adds the new label. If the label does not exist, `ensureLabel` creates it with the color of its state.
- `publishStatus` in `apps/factory/src/temporal/status.ts` calls `setStatusLabel` only when the label of the new state is not equal to `task.statusLabel` in the database.
- `docs/DECISIONS.md`, section "Task states and status labels", has a table with one label for each state. The "Cancel" section names `factory-cancelled`.

## Required behavior

| Label | Color | States |
|---|---|---|
| `factory-working` | `c5def5` | `queued`, `spec_running`, `coding`, `reviewing` |
| `factory-needs-you` | `fbca04` | `spec_review`, `needs_spec_change`, `stopped` |
| `factory-failed` | `d73a4a` | `failed` |
| `factory-pr-ready` | `0e8a16` | `pr_ready` |
| `factory-done` | `6f42c1` | `merged`, `pr_closed`, `cancelled` |

```mermaid
flowchart LR
  W[factory-working] --> N[factory-needs-you]
  N --> W
  W --> F[factory-failed]
  F --> W
  W --> P[factory-pr-ready]
  P --> W
  P --> D[factory-done]
  W --> D
  N --> D
  F --> D
```

- A change between two states with the same label sends no request to GitHub. The existing check in `publishStatus` does this.
- `setStatusLabel` removes the new status labels, other than the label that it sets. It does not remove `factory`, an old status label, or other labels.

## Requirements

- R1. `TASK_STATE_INFO[s].label` and `TASK_STATE_INFO[s].color` agree with the table in "Required behavior" for each of the 12 states.
- R2. The states that share a label have the same color.
- R3. `STATUS_LABELS` contains exactly the 5 new labels.
- R4. The code has no list of old label names (no `OLD_STATUS_LABELS`). `setStatusLabel` removes a label only when it is in `STATUS_LABELS` and is not the label that it sets.
- R5. `setStatusLabel` does not remove the label `factory`, a label that is not in `STATUS_LABELS` (an old label such as `factory-coding` included), or the label that it sets.
- R6. `ensureLabel` creates `factory-needs-you` with the color `fbca04`, and `factory-done` with `6f42c1`.
- R7. `docs/DECISIONS.md`: the table "Task states and status labels" shows the new label of each state. A new decision tells the reason: a label shows what a person must do, not the step of the task. It tells that the factory does not remove the old labels: a person removes them by hand. It does not name `OLD_STATUS_LABELS`.
- R8. `docs/ALTERNATIVES.md` records "one label for each state" as not selected. Reason: noise in the issue timeline, and the dashboard and the status comment already show the step. It also records "the factory removes the old labels for one release" as not selected. Reason: the owner removes them by hand, and the code stays clean.
- R9. No text in `docs/`, `README.md`, or the code names an old label as a current label. The specs of old tasks in `docs/specs/` do not change.
- R10. `pnpm` lint, type check, and tests pass.

## Design

- `packages/shared/src/states.ts`: change only the `label` and `color` fields of `TASK_STATE_INFO`. Do not change `title`, `final`, or the other lists.
- `apps/factory/src/github/github.ts`: remove the constant `OLD_STATUS_LABELS` and its comment. `setStatusLabel` removes a label `n` when `n !== label` and `STATUS_LABELS.includes(n)`. This is the filter of the code before the PR. `STATUS_LABELS` stays the list of the current labels.
- `ensureLabel` needs no change: it finds the first state with the label, and R2 makes the color the same for all states of the label.
- `publishStatus` needs no change. A task with the stored label `factory-coding` that goes to `reviewing` gets `factory-working`, because the stored label is not equal. `setStatusLabel` keeps `factory-coding` on the issue. A person removes it by hand.
- The dashboard needs no change. The task page shows `TASK_STATE_INFO[state].label`, and the board uses the states.
- `docs/DECISIONS.md`:
  - Change the "Label" column of the table in "Task states and status labels".
  - Keep the section "Five status labels" (date 2026-11-17) with the reason and the table. Replace the line about `OLD_STATUS_LABELS` with: the factory removes only the 5 current labels; the repository owner removes the old labels from the issues and the repositories by hand.
  - In "Cancel", change `factory-cancelled` to `factory-done`. The lines that name `factory-failed` stay.
- `docs/ALTERNATIVES.md`: in the section "Status labels", keep "one label for each state" and add "the factory removes the old labels for one release" with the reason of R8.
- The pipeline settings do not change, so `docs/PIPELINE.md` does not change.

## Tests

In `apps/factory/test/text.test.ts`, in the `label colors` group. Use the existing fake of the Octokit client.

- T1 (R1, R2): for each state, the label and the color are the values of the table. For each label, all its states have one color.
- T2 (R3): `STATUS_LABELS` sorted equals the 5 new labels sorted.
- T3 (R4, R5): a fake issue has the labels `factory`, `bug`, `factory-needs-you`. `setStatusLabel(..., 'factory-working')` calls `removeLabel` only for `factory-needs-you`, and `addLabels` with `factory-working`. This replaces the test "removes an old status label".
- T4 (R5): a fake issue has `factory` and `factory-working`. `setStatusLabel(..., 'factory-working')` calls no `removeLabel` and no `addLabels`.
- T6 (R4, R5): a fake issue has `factory` and `factory-coding`. `setStatusLabel(..., 'factory-working')` calls no `removeLabel`, and calls `addLabels` with `factory-working`.
- T5 (R6): change the existing `ensureLabel` test, or add cases: `factory-needs-you` gives `fbca04`, `factory-done` gives `6f42c1`.
- The existing tests in `pull-request.test.ts` use `TASK_STATE_INFO.pr_ready.label` and need no change.

## Out of scope

- The removal of the old labels from the issues by the factory. The owner does it by hand.
- The deletion of the old labels from the repositories, and a change of the color of a label that already exists.
- A change of the task states, the status comments, the dashboard, or the board lanes.
