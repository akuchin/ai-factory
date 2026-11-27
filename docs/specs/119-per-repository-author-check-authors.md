## Summary

**Problem**
- The factory refuses issues, and hides comments and PR reviews, of team members with a private organization membership: a GitHub App cannot see it, so they look like strangers. In a private repository this blocks the team for little protection.

**Idea**
- Each repository in the factory settings gets an author mode: "trusted" (the current rule) or "any" (no author check).
- The one function that decides "is this author trusted" gets the mode of the repository. All places that filter human input (the issue author, issue comments, PR reviews, review threads) use this function, so one setting controls all of them.
- "trusted" stays the default, so nothing changes for a repository that does not set the mode.

**What the agent will do**
1. Add the author mode to the repository settings schema in `apps/factory/src/config.ts`, and its default "trusted" to `apps/factory/factory.defaults.yaml`.
2. Give the mode to the trust check in `apps/factory/src/github/github.ts`, and use this check in the poller (`apps/factory/src/poller.ts`) and in the PR round builder (`apps/factory/src/github/pr-source.ts`) in place of their own list compare.
3. Log one warning in the repository checker (`apps/factory/src/repo-checker.ts`) when a public repository has the mode "any", at the start and after each settings reload.
4. Document the setting in `docs/DECISIONS.md` and `README.md`, and add tests for both modes.

**Result**
- Issue of a member with a private membership gets a refusal → with "any", the task starts and the agent sees all comments and reviews. Repositories with no setting: no change.

**No change**
- Old refusal comments stay; the rules for Bots do not change.
- The factory does not refuse "any" on a public repository. It only warns.

**Risks and assumptions**
- With "any" on a public repository, a stranger can give a task to an agent that has secrets. The operator accepts this risk.
- The visibility of the repository comes from the periodic repository check, so the warning comes after the first check, not before the first poll.

## Goal

Let an operator turn off the author check for one repository, so that the members of an organization with private memberships can give tasks. Keep the current rule as the default.

## Current behavior

- `trustedAuthor(association, userType)` in `apps/factory/src/github/github.ts:39` accepts `OWNER`, `MEMBER`, `COLLABORATOR`, or `userType === 'Bot'`.
- `listLabeledIssues()` (`github.ts:176`) sets `trusted` of each labeled issue with `trustedAuthor()`. The poller refuses an untrusted issue with `refuseIssue()` (`poller.ts:109`) and writes the `ISSUE_REFUSAL` comment.
- `issueSnapshot()` (`github.ts:248`) keeps only trusted comments and sets `hiddenComments`.
- `prEvent()` (`poller.ts:173,181`) takes a `CHANGES_REQUESTED` review only when `TRUSTED_ASSOCIATIONS.includes(r.association)`. There is no Bot rule.
- `roundFromThreads()` (`pr-source.ts:24`) takes a thread only when the first comment has a trusted association, and takes a reply only when it is trusted or a Bot reply that starts with "AI Factory:".
- `RepoSettings` (`github.ts:13`) has `repo`, `auth`, and `label`. There is no author setting.
- GitHub gives `author_association` from the view of the token. An App token does not see a private organization membership, so a member gets `CONTRIBUTOR` or `NONE`.

## Required behavior

- A repository entry in `factory.yaml` can set `authors: trusted | any`. The default is `trusted`, from `defaults.repository` in `apps/factory/factory.defaults.yaml`.
- `trusted`: the current behavior, with no change.
- `any`: each author is accepted for the issue, the issue comments, the PR reviews, the first comments of review threads, and the thread replies.
- With `authors: any` on a public repository, the factory logs one warning for each start and for each reload of `factory.yaml`.
- A change of `authors` applies after a reload. The next poll starts a task for an issue that was refused before. The factory writes no second refusal comment and does not delete the old one.

## Requirements

- R1. The repository schema in `apps/factory/src/config.ts` has `authors: z.enum(['trusted', 'any'])`. It is required in the schema, and the value comes from the defaults layer.
- R2. `apps/factory/factory.defaults.yaml` has `authors: trusted` in `defaults.repository`, with a comment that tells the two values. The code has no default value of `authors`.
- R3. An unknown value (for example `authors: everyone`) fails the config load with an error that names the key `authors`.
- R4. With no `authors` key, an issue, an issue comment, a review, and a thread of a `CONTRIBUTOR` or `NONE` author are refused or hidden as now. The existing tests pass with no change of their expectations.
- R5. With `authors: any`, `listLabeledIssues()` marks an issue of a `CONTRIBUTOR` or `NONE` author as trusted, and the poller starts a task for it.
- R6. With `authors: any`, `issueSnapshot()` keeps all comments, and `hiddenComments` is 0.
- R7. With `authors: any`, `prEvent()` takes a `CHANGES_REQUESTED` review of a `CONTRIBUTOR` or `NONE` author and logs no "ignores the review" line.
- R8. With `authors: any`, `roundFromThreads()` takes a thread whose first comment has a `CONTRIBUTOR` or `NONE` association, and takes its replies.
- R9. `poller.ts` and `pr-source.ts` do not use `TRUSTED_ASSOCIATIONS.includes(...)`. They call `trustedAuthor()` with the mode of the repository.
- R10. With `authors: trusted`, a review and a thread comment of a Bot are treated as now (the Bot rule does not extend to reviews and threads).
- R11. With `authors: any` on a repository where the repository check reports public, the factory logs exactly one warning for this repository until the next reload of `factory.yaml`. After a reload it logs it one time again. A private repository, or `authors: trusted`, gives no warning.
- R12. The log text of a refused issue and of an ignored review still names the trusted associations.
- R13. `docs/DECISIONS.md` "Who can give a task" and `README.md` tell the setting. Type check, lint, tests, and `apps/factory/test/no-comments.test.ts` pass.

## Design

### Settings

- `config.ts`: add `authors: AuthorsMode` to the repository object, with `export const AuthorsMode = z.enum(['trusted', 'any'])`. `RepoConfig` gets the field from the schema type.
- `factory.defaults.yaml`, `defaults.repository`:
  ```yaml
    # trusted: only issues, comments, and reviews of OWNER, MEMBER, COLLABORATOR, or a Bot. any: of all authors.
    authors: trusted
  ```
- Also add `authors` to the commented `repositories` example in `factory.defaults.yaml`.

### Trust check

- `RepoSettings` in `github.ts` gets `authors: 'trusted' | 'any'`. Each place that builds a `RepoSettings` for a `with` repository (`temporal/epic.ts:34,137`, `temporal/pull-request.ts:254`, and other places that the type check finds) copies `authors` of the main repository, like `label`.
- New signature: `trustedAuthor(authors, association, userType)`. It returns `true` when `authors === 'any'`, else the current rule.
- `listLabeledIssues()` and `issueSnapshot()` pass `r.authors`.
- `poller.ts prEvent()`: `const accepted = (r) => trustedAuthor(repo.authors, r.association, undefined)`. Use it in the loop and in the `reviewIds` filter. `undefined` keeps the current rule for Bots (R10).
- `pr-source.ts roundFromThreads()` gets the mode as a new parameter: `roundFromThreads(authors, reviews, threads)`. `trusted(c)` becomes `trustedAuthor(authors, c.association, undefined)`. The caller in the GitHub client passes `repo.authors`.
- `TRUSTED_ASSOCIATIONS` stays exported for the log texts (R12) and for `simulated-pr.ts`.

### Public repository warning

- `RepoChecker` keeps a `Set` of repository names that got the warning. It clears the set in `holder.onReplace` (a reload of `factory.yaml`).
- `diagnoseRepository()` already reads `isPrivate` with `probeRepository()`. Return it to `run()` (for example as a second value next to the checks), or let `run()` read it from the probe result. When `r.authors === 'any'`, the repository is public, and the name is not in the set, log with `log('checks', ...)`:
  "`<repo>`: authors: any on a public repository. Each person can write a comment that goes to the agent, and the author can change the issue text after the label."
  Then add the name to the set.
- The factory does not refuse the configuration.

### Change of the mode

- No migration. The poller reads `trusted` again at each poll. The in-memory `refused` set only stops a second log line and comment for an untrusted issue; a trusted issue does not reach `refuseIssue()`, so the task starts.

```mermaid
flowchart LR
  A[Issue, comment, review, thread] --> B{authors of the repository}
  B -- any --> C[Accept]
  B -- trusted --> D{OWNER, MEMBER, COLLABORATOR, or Bot rule}
  D -- yes --> C
  D -- no --> E[Refuse or hide]
```

### Documentation

- `docs/DECISIONS.md`, "Who can give a task": add the setting, the reason (an App token does not see a private organization membership; team access does not give `COLLABORATOR`), the default `trusted`, the warning, and the risk on a public repository.
- `README.md`: `authors` in the `repositories` example, a row `repositories[].authors` in the settings table, and a note at "Add the label `factory` to an issue".

## Tests

- `config.test.ts` or `config-defaults.test.ts`: no key gives `trusted` (R1, R2). `authors: any` loads. `authors: everyone` fails with an error that contains `authors` (R3).
- `github.test.ts`: `listLabeledIssues()` and `issueSnapshot()` with a `NONE` and a `CONTRIBUTOR` author, in both modes. With `trusted`, `hiddenComments` is 2 as now; with `any`, it is 0 and all comments are kept (R4, R5, R6).
- `poller.test.ts`: an untrusted issue in both modes (refusal vs. task start); a `CHANGES_REQUESTED` review of a `NONE` author in both modes (ignored vs. review event) (R4, R5, R7).
- `pr-source.test.ts`: `roundFromThreads()` with a `NONE` first comment and a `NONE` reply in both modes; a Bot first comment with `trusted` is not taken (R8, R10).
- `repo-checker.test.ts`: public + `any` logs one warning over two check runs; after a config replace, one more; private or `trusted` logs none (R11).
- Existing tests are updated only for the new parameters (R4, R9).
- Run type check, lint, and all tests, including `no-comments.test.ts` (R13).

## Out of scope

- A `permission` mode that reads the repository permission of each author. The enum lets it come later with no format change.
- A change of the Bot rule for reviews and threads.
- A deletion or an edit of old refusal comments.
- A refusal of `authors: any` on a public repository.
- A UI field for the setting on the "Repositories" page.
