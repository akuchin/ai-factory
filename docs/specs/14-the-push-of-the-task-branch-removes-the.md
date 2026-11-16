## Summary

**Problem**
- The factory pushes the task branch (`factory/<issue number>`) to GitHub with a forced push. If a person adds commits to this branch on GitHub, the next push of the factory deletes them, and nobody gets a warning.

**Idea**
- We keep the forced push. The factory keeps its own copy of the repository and does not read the branch back from GitHub, so the factory is the only owner of the branch.
- We write this ownership as a clear rule for the users: a person must not push to the task branch. A person who wants a change writes a spec comment, a review instruction, or a comment on the PR. A forced push that keeps the commits of a person was examined and is not selected.

**What the agent will do**
1. Change the decision about the push in `docs/DECISIONS.md`: write the rule, the reason, and what happens to commits of a person.
2. Add the rule to `README.md`, in the part about how the factory pushes the branch, so that each user sees it.
3. Record the rejected approach (a push that refuses to overwrite commits of a person) in `docs/ALTERNATIVES.md`, with the reason.
4. Extend the code comment of the push function in `apps/factory/src/git/mirror.ts`, so that a developer sees the rule next to the forced push.

**Result**
- Before: the overwrite of the commits of a person is a silent surprise. After: the documents tell each user that the branch belongs to the factory and that a push of a person to it is lost.

**No change**
- The push itself, the Git commands, the mirror, the dashboard, the workflow, and the pipeline settings do not change.

**Risks and assumptions**
- Assumption: the issue removed the first option (keep commits of a person), so only the documentation option remains.
- Risk: a person who does not read the documents can still lose commits. A technical guard is out of scope.

## Goal

Make the ownership of the task branch an explicit, documented rule. The forced push stays.

## Current behavior

- `GitMirror.push` in `apps/factory/src/git/mirror.ts` runs `git push --quiet --force origin refs/heads/<branch>:refs/heads/<branch>`.
- The mirror does not fetch the task branch from GitHub before the push. Commits that a person pushed to `factory/<issue>` on GitHub are not in the mirror, so the forced push removes them.
- `docs/DECISIONS.md`, section "Repository transfer", has only one line: "The factory owns the task branch. The push uses `--force`." It does not tell the user what to do or what happens.
- `README.md` (section "Configure a repository", the paragraph "The agent container gets no GitHub token...") tells that the factory pushes the branch, but has no rule for persons.
- `docs/ALTERNATIVES.md` has no entry for a safer push.

## Required behavior

The documents tell that the factory owns the task branch, that a person must not push to it, why, and what to do in place of a push. The code does not change its behavior.

## Requirements

- R1. In `docs/DECISIONS.md`, the bullet "The factory owns the task branch. The push uses `--force`." is replaced by a short block that tells:
  - the factory owns the branch `factory/<issue number>` and pushes it with `--force`;
  - a person must not push to this branch; the next push of the factory removes the commits of a person with no warning;
  - the reason: the mirror is the source of the branch, and the factory does not fetch the task branch back from GitHub;
  - what a person does in place of a push: a spec comment or an instruction in the dashboard, or a comment on the PR; after the merge or close of the PR, the person can make their own branch;
  - the date 2026-11-16 and a reference to issue #14.
- R2. `README.md` has the rule "Do not push to the branch `factory/<issue number>`" next to the sentence "Then the factory pushes the branch `factory/<issue number>` itself." It tells that the factory push removes such commits, and it tells the alternative (a comment in the dashboard or on the PR).
- R3. `docs/ALTERNATIVES.md` has a new section, for example "## Push of the task branch", with: the approach `git push --force-with-lease` (or a fetch and a check before the push) that refuses to overwrite commits of a person; the reason that it is not selected (the factory then must stop the task or merge the foreign commits, and the agent runs on the mirror copy, so it is more code and more states for a rare case; the documented rule is enough for stage 1 to 3); the date 2026-11-16; the condition that can change the result (many users push to task branches). The table in "## Summary" of `docs/ALTERNATIVES.md` gets a row for it.
- R4. The JSDoc comment of `GitMirror.push` in `apps/factory/src/git/mirror.ts` tells that the push uses `--force` because the factory owns the task branch, and points to `docs/DECISIONS.md`. The Git arguments do not change.
- R5. All new text is in Simplified Technical English, like the rest of the documents.
- R6. No other file changes. Files in `.ai-factory/` and `.github/workflows/` do not change. `docs/PIPELINE.md` does not change, because no pipeline setting changes.

## Design

Documentation only, plus one code comment.

```mermaid
flowchart LR
  agent["Agent run"] -->|bundle| mirror["Factory mirror<br/>source of factory/issue"]
  mirror -->|"push --force"| gh["GitHub branch factory/issue"]
  person["Person"] -.->|"must not push"| gh
  person -->|"comment in dashboard or on PR"| agent
```

- DECISIONS.md: change the existing bullet in place (R1). Do not add a new top-level section; the rule belongs with the other decisions in "Repository transfer".
- README.md: add one or two sentences after the existing paragraph (R2).
- ALTERNATIVES.md: follow "How to add an entry": what it is, why not selected, date, condition (R3).
- mirror.ts: change only the comment above `push` (R4).

## Tests

- No new automated test: the behavior of the code does not change.
- Run the existing checks of the repository (`pnpm` lint, type check, and tests) and they pass.
- Manual check: `git diff --stat` shows only `docs/DECISIONS.md`, `README.md`, `docs/ALTERNATIVES.md`, and `apps/factory/src/git/mirror.ts`.
- Manual check: the Git arguments in `GitMirror.push` are the same as before (`--quiet --force origin refs/heads/<branch>:refs/heads/<branch>`).
- Manual check: each part of R1 and R3 is in the text.

## Out of scope

- A change of the push to `--force-with-lease`, a fetch before the push, or a merge of commits of a person.
- A warning in the dashboard or on the PR, or a GitHub branch protection rule.
- A change of the branch name.
