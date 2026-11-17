## Summary

**Problem**
- The Reports page has a table of merged PRs. It shows only times.
- The operator cannot see which task needed PR review rounds, or how its spec was approved.

**Idea**
- The server already sends the round count and the approval kind for each row. We show them in two new columns.
- The texts of the approval kinds go to one shared list. The cards above the table and the table read this list, so their texts stay the same.

**What the agent will do**
1. Add the shared list of approval kinds (a long title for the cards, a short text for the table) in `packages/shared/src/api.ts`.
2. Add two text helpers (a number or a dash, an approval text or a dash) in `apps/dashboard/src/format.ts`, so that tests can check them.
3. Add the columns "PR rounds" and "Spec approval" to the table, and make the cards use the shared list, in `apps/dashboard/src/views/ReportsView.vue`.
4. Add tests for the helpers and the list in `apps/dashboard/test/format.test.ts`.
5. Record the decision in `docs/DECISIONS.md`, in the Reports page section.

**Result**
- PR rounds: not shown → a number, or "—" for none.
- Spec approval: not shown → "person", "auto", "no questions", "timeout", or "—" when not known.

**No change**
- Server, report data, and database.
- Other table columns, and the cards (texts, order, values).
- The approval sentences in the PR description.

**Risks and assumptions**
- The PR description keeps its own approval sentences, because they are full sentences for GitHub, not labels.
- The shared list sits next to the rework cause titles, which already live in the shared package.
- Spec v2 changes only the form of this Summary, for the PR review. The requirements and the design do not change.

## Goal

The operator can see in the lead time table which task needed PR rounds and how the spec of each task was approved.

## Current behavior

- `LeadTimeRow` (`packages/shared/src/api.ts`) has `prRounds: number` and `specApprovedBy: SpecApprovalKind | null`. `apps/factory/src/reports/flow.ts` fills them.
- `ReportsView.vue` shows 7 columns in the lead time table: Task, PR, Labeled, Merged, Lead time, Label → PR ready, PR ready → merge. It does not show `prRounds` or `specApprovedBy`.
- `ReportsView.vue` has a local constant `APPROVAL_KINDS` with the labels of the KPI cards of the block "Work with no person": "Approved by a person", "No open questions", "Questions timeout", "Mode \"auto\"", in this order: `person`, `no_questions`, `timeout`, `auto`.
- `SpecApprovalKind` is `'person' | 'auto' | 'no_questions' | 'timeout'` in `packages/shared/src/spec.ts`.

## Required behavior

- The lead time table has two more columns at the end: "PR rounds" and "Spec approval".
- "PR rounds" shows the number of rounds. For 0, it shows "—".
- "Spec approval" shows `person` → "person", `auto` → "auto", `no_questions` → "no questions", `timeout` → "timeout", `null` → "—".
- The KPI cards and the table get the texts of the approval kinds from one constant.

## Requirements

- R1. The lead time table has the header cells "PR rounds" (class `num`) and "Spec approval", after "PR ready → merge".
- R2. A row with `prRounds` > 0 shows the number, for example "2". A row with `prRounds` = 0 shows "—".
- R3. A row shows the short text of `specApprovedBy`: "person", "auto", "no questions", "timeout". A row with `specApprovedBy` = `null` shows "—".
- R4. `packages/shared/src/api.ts` exports `SPEC_APPROVAL_KINDS` (the kinds in the card order: `person`, `no_questions`, `timeout`, `auto`) and `SPEC_APPROVAL_TITLES: Record<SpecApprovalKind, { title: string; short: string }>`. `title` is the current card label. `short` is the text of R3.
- R5. `ReportsView.vue` has no local `APPROVAL_KINDS`. The KPI cards use `SPEC_APPROVAL_KINDS` and `SPEC_APPROVAL_TITLES[k].title`. The table uses the helper of R6, which uses `SPEC_APPROVAL_TITLES[k].short`.
- R6. `apps/dashboard/src/format.ts` exports `countOrDash(n: number): string` ("—" for 0, else the number as text) and `specApprovalShort(k: SpecApprovalKind | null): string` ("—" for `null`).
- R7. The KPI cards show the same labels, in the same order, with the same values as before. The other columns do not change.
- R8. `pnpm -r typecheck`, `pnpm -r test`, and `pnpm lint` pass.
- R9. `docs/DECISIONS.md`, section "Process facts and the Reports page" (or the "Work with no person" item), tells that the lead time table shows the PR rounds and the spec approval of each task, and that the approval texts are in `SPEC_APPROVAL_TITLES` in the shared package.

## Design

```mermaid
flowchart LR
  S["shared: SPEC_APPROVAL_KINDS + SPEC_APPROVAL_TITLES"] --> C["KPI cards: title"]
  S --> F["format.ts: specApprovalShort"]
  F --> T["Lead time table: Spec approval column"]
  N["format.ts: countOrDash"] --> R["Lead time table: PR rounds column"]
```

- Shared, next to `REWORK_CAUSE_TITLES`:
  - `SPEC_APPROVAL_KINDS = ['person', 'no_questions', 'timeout', 'auto'] as const satisfies readonly SpecApprovalKind[]`.
  - `SPEC_APPROVAL_TITLES`: `person` → `{ title: 'Approved by a person', short: 'person' }`, `no_questions` → `{ title: 'No open questions', short: 'no questions' }`, `timeout` → `{ title: 'Questions timeout', short: 'timeout' }`, `auto` → `{ title: 'Mode "auto"', short: 'auto' }`.
  - Import `SpecApprovalKind` as a type in `api.ts` (it is already imported from `./spec`).
- `format.ts` imports `SPEC_APPROVAL_TITLES` and the type from `@ai-factory/shared`.
- Table cells: `<td class="num" :class="{ sub: !r.prRounds }">{{ countOrDash(r.prRounds) }}</td>` and `<td class="sub nowrap">{{ specApprovalShort(r.specApprovedBy) }}</td>`.
- Do not change `APPROVAL_TEXT` in `apps/factory/src/github/pr.ts`: it holds sentence parts for the PR body, with a different form.
- No change to the API, the database, or `flow.ts`.

## Tests

In `apps/dashboard/test/format.test.ts`:
- `countOrDash(0)` is "—", `countOrDash(1)` is "1", `countOrDash(12)` is "12" (R2, R6).
- `specApprovalShort` gives "person", "auto", "no questions", "timeout" for the four kinds and "—" for `null` (R3, R6).
- `SPEC_APPROVAL_KINDS` is `['person', 'no_questions', 'timeout', 'auto']`, and the `title` values are the four current card labels in this order (R4, R7).

Then run `pnpm -r typecheck`, `pnpm -r test`, and `pnpm lint` (R8). The template change (R1, R5) is checked by `vue-tsc`.

## Out of scope

- A sort or a filter of the table by the new columns.
- A change of the report data on the server.
- A change of the PR body texts.
- A link from the PR rounds number to the rounds on the task page.
