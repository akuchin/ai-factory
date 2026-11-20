## Summary

**Problem**
- A reviewer writes "resolve the conflicts" on a factory PR. The triage step sometimes sends the remark to the spec step, and the factory writes a new spec version for no reason.
- The reason: the triage text defines a spec problem as "the remark conflicts with a requirement". The model mixes this word with a merge conflict. The code step also gets no instruction on how to resolve a merge conflict.

**Idea**
- We remove the word "conflict" from the definition of a spec problem. We add one rule to the fixed part of the prompts, which a project cannot replace: a merge conflict with the base branch is never a spec problem.
- The triage can check the conflict itself with a dry-run merge. The code step gets one method to resolve it: merge the base branch, never rebase.

**What the agent will do**
1. Rewrite the definition of the kind "spec" in `apps/factory/prompts/role/triage.md` with no word "conflict", so that the model does not see a merge conflict in it.
2. Add the merge conflict rule to `apps/factory/prompts/contract/triage.md`: such a remark is "code" when the PR has a conflict, and "no_change" with an answer when it has none.
3. Add the same rule to the PR review part of `apps/factory/prompts/contract/code.md`, with the instruction to run a merge of the base branch and never a rebase.
4. Update the prompt snapshots in `apps/factory/test/__snapshots__/prompts.test.ts.snap`, and add checks in `apps/factory/test/prompts.test.ts`.

**Result**
- Before: "resolve the conflicts" can start a new spec version. After: it goes to the code step, which merges the base branch, or it gets an answer when the PR has no conflict.

**No change**
- The workflow code, the triage result format, the routes, and the conflict text of the epic stories. The sync before the push and the conflict mark of a PR are other stories of the epic.

**Risks and assumptions**
- The rules go to the contract files and not to the role files. A project can replace a role file with its own text, but not a contract file. The issue names the role files, but the role file for the code step has no PR review part.
- The triage checks for a conflict with `git merge-tree`. This needs Git 2.38 or later in the agent image.
- The model can still select a wrong kind. The sync before a PR round (a later story) gives a fact in place of a guess.

## Goal

The triage step and the code step stop mixing a merge conflict with a spec problem. This is part C (the prompt part) of epic #58.

## Current behavior

- `apps/factory/prompts/role/triage.md`, step 2: `"spec": the approach of the spec is wrong, or the remark conflicts with a requirement of the spec.` No rule tells what to do with a remark about a merge conflict.
- `apps/factory/prompts/contract/triage.md` has the result format. It has the variables `branch` and `defaultBranch`.
- `apps/factory/prompts/role/code.md` has no `hasPrReview` part. The `{{#hasPrReview}}` block is in `apps/factory/prompts/contract/code.md`. It tells nothing about merge conflicts.
- A project can replace the role text with its "instructions". It cannot replace the contract text.
- `apps/factory/test/prompts.test.ts` has the snapshots `triage` and `code with the PR review`.

## Required behavior

- The definition of the kind "spec" has no word "conflict".
- The triage prompt has a rule: a remark that asks to resolve a merge conflict with the base branch is never "spec". The triage checks the PR. If the branch has a conflict with `origin/<base>`, the kind is "code". If it has no conflict, the kind is "no_change", and the reply tells that the branch merges with no conflict.
- The code prompt with a PR review has the same rule and the method: run `git merge origin/<base>`, resolve each conflict, keep the behavior of the spec and of the base branch, and commit the merge. Never rebase, and never rewrite the commits of the branch.
- The rules apply also when a project replaces the role text.

## Requirements

- R1. In `apps/factory/prompts/role/triage.md`, the item "spec" has no word "conflict". Proposed text: `"spec": the approach of the spec is wrong, or the remark contradicts a requirement of the spec.`
- R2. `apps/factory/prompts/contract/triage.md` has a rule about merge conflicts with the base branch `origin/{{defaultBranch}}`:
  - A remark about a merge conflict with the base branch is never "spec".
  - To check for a conflict, run `git merge-tree --write-tree HEAD origin/{{defaultBranch}}`. Exit code 1 means a conflict.
  - With a conflict: "code". With no conflict: "no_change", and the reply tells that the branch merges with no conflict.
- R3. The `{{#hasPrReview}}` block of `apps/factory/prompts/contract/code.md` has the rule of R2 (never "spec") and the method: run `git merge origin/{{defaultBranch}}`, resolve each conflict, keep the behavior of the spec and of the base branch, run the check if there is one, and commit the merge. Never rebase, and never rewrite the commits of the branch.
- R4. The rendered triage prompt and the rendered code prompt with `pr-review.json` contain the rules of R2 and R3 also when the project has its own role text.
- R5. The rule texts in R2 and R3 contain no branch name in a fixed form. They use `{{defaultBranch}}`.
- R6. The prompt snapshots are updated, and `pnpm test` passes.

## Design

The rules go to the contract files, because a contract file stays when a project replaces the role text (R4). The role file keeps only the wording fix (R1).

Proposed text in `contract/triage.md`, after the list of the item fields:

```
- A merge conflict with the base branch is never "spec": a merge conflict is not a spec problem.
  For a remark that asks to resolve a merge conflict, run: git merge-tree --write-tree HEAD origin/{{defaultBranch}}
  Exit code 1 means a conflict: then the kind is "code". Exit code 0 means no conflict: then the kind is
  "no_change", and the reply tells that the branch merges into {{defaultBranch}} with no conflict.
```

Proposed text in `contract/code.md`, in the `{{#hasPrReview}}` block:

```
- A remark about a merge conflict with the base branch is never a spec change. To resolve the conflict, run
  "git merge origin/{{defaultBranch}}", resolve each conflict, keep the behavior of the spec and of the base branch,
  and commit the merge. Never rebase, and never rewrite the commits of the branch.
```

`contract/triage.md` and `contract/code.md` already declare `defaultBranch` in `vars`. No change in `apps/factory/src/prompts/vars.ts`.

The word "conflict" in "two requirements conflict" in `role/code.md` and `contract/code.md` stays. It is about the "blocked" result of the code step, not about the triage.

```mermaid
flowchart LR
  R[Remark: resolve the conflicts] --> T{Triage: git merge-tree}
  T -- conflict --> C[kind code]
  T -- no conflict --> N[kind no_change + reply]
  C --> M[Code step: git merge origin/base]
```

## Tests

In `apps/factory/test/prompts.test.ts`:

- T1 (R1). The rendered `triage` prompt: the line with `"spec":` does not contain "conflict".
- T2 (R2, R5). The rendered `triage` prompt contains `never "spec"` and `git merge-tree --write-tree HEAD origin/main` (the `defaultBranch` of the test base).
- T3 (R3). The rendered `code with the PR review` prompt contains `git merge origin/main` and `Never rebase`. The `code first run` prompt does not contain them.
- T4 (R4). With a project role text for the triage and for the code step with `pr-review.json`, the rendered prompts still contain the rules of T2 and T3.
- T5 (R6). Update the snapshots with `vitest -u` and check the diff: only the changed lines differ. `pnpm test` passes.

## Out of scope

- The sync with the base branch before each push, the conflict round, and `maxConflictRounds` (stories `push-sync-clean` and `push-sync-conflict`).
- The conflict mark of a PR, the badge, `prConflict`, and the **Resolve conflicts** button (stories `pr-conflict-mark` and `pr-conflict-round`).
- The sync before the triage and its result in `pr-review.json` (story `pr-round-sync`).
- A new triage kind for a merge conflict. The epic rejects it as the only fix.
- The `mergeConflict` text of an epic story in `apps/factory/src/temporal/workflows.ts`.
- The spec step prompt.
- `docs/DECISIONS.md` and `docs/ALTERNATIVES.md`: the epic records the decision. The stories that add the sync write it.
