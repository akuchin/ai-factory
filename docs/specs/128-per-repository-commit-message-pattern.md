## Summary

**Problem**
- A GitHub rule of the repository refuses each commit whose message does not start with a task tag (for example `TECH` or `ABC-12`). The factory does not know it, so the push fails after the work, or a person cannot merge the PR.

**Idea**
- The operator copies the GitHub rule into the factory settings of the repository. The task tag is the Jira key, or the start of the GitHub issue title that matches the rule. The factory puts the tag before each of its commit messages and PR titles that do not match, a Git hook in the agent container does the same for the agent commits, and a last check stops a wrong commit before the push. An issue with a wrong title does not start: the factory asks once for a new title.

**What the agent will do**
1. Add the setting and its check in `apps/factory/src/config.ts`, `config-rules.ts`, and `factory.defaults.yaml`.
2. Add one function that adds the tag, and use it for each commit message and PR title in `apps/factory/src/temporal/` and `domain/task.ts`.
3. Find the tag at the task start in `apps/factory/src/poller.ts`, keep it with the task, and refuse a wrong title with one comment.
4. Give the tag, the rule, and the hook to the agent container (`agent/inputs.ts`, `scripts/setup.sh`, `prompts/contract/code.md`), and check the agent commits after import in `temporal/step-result.ts`.
5. Update `README.md` and `docs/DECISIONS.md`.

**Result**
- Push refused or PR not mergeable → each commit and PR title matches; wrong issue title → no start and one comment; Jira PR title `PROJ-7: Title` → `PROJ-7 Title`.

**No change**
- Repositories with no rule, the workflow replay, branch names, pipeline settings, tasks that started before.

**Risks and assumptions**
- Changes a decision: the Jira PR title loses the colon after the key, also with no rule.
- The tag and rule are kept at the task start; a later title or setting change does not affect a running task.
- A wrong agent commit gives a blocking finding (as a protected file change), so the next round can fix it; the hook replaces project hooks such as husky in the container; partner repositories get the hook but no check.

## Goal

The factory makes only commits and PR titles that match the commit message pattern of the repository. It refuses a GitHub issue with a title that gives no task prefix, before it starts an agent.

## Current behavior

- `factory.yaml` has no commit message setting.
- The factory makes these messages (none has a task prefix):
  - spec commit: `apps/factory/src/temporal/task.ts:111`, `Add the approved spec v<n> for ...`;
  - epic plan commit: `apps/factory/src/temporal/epic.ts:92`;
  - story squash commits for the final epic PR: `epic.ts:272`, `epic.ts:318`;
  - title of the story PR merge: `epic.ts:271`, `<story title> (#<n>)`;
  - base branch merges: `apps/factory/src/temporal/sync.ts:91` and `sync.ts:102`, `Merge <a> into <b>`;
  - PR title: `prTitle()` in `apps/factory/src/domain/task.ts:33`. GitHub: `<title>`. Jira: `<key>: <title>`. Epic PR: `prTitle({ ...task, title: 'Epic: ' + title })` in `epic.ts:444`. Task and story PR: `pull-request.ts:313`, `pull-request.ts:326`.
- The agent writes free commit messages (`apps/factory/prompts/contract/code.md:6`).
- `importBranches()` in `apps/factory/src/temporal/step-result.ts` imports the agent bundles and gives a blocking finding for a change of a protected folder. It does not check the commit messages.
- `Poller.pollRepo()` refuses an issue of an author with no access with one comment (`refuseIssue()`, marker `ISSUE_REFUSAL`). It does not check the title.
- The poller saves the per-task settings `github_write` and `git_author` once, at the start (`saveTaskSettings()`, `coalesce`).

## Required behavior

- An operator can set `repositories[].commitMessage.pattern`. With no pattern, the behavior is as now, except the Jira PR title.
- When a task starts, the factory finds the task prefix: the Jira key, or group 1 of the match of the GitHub issue title. A GitHub issue (or a Jira key) that does not match does not start. The factory writes one comment.
- Each message and title that the factory makes gets the prefix if its first line does not match.
- In the agent container, a `commit-msg` hook adds the prefix to each agent commit that does not match.
- After the import of the agent branch, each new commit of the main repository must match. If not, the step gets a blocking finding, and the factory does not push.

## Requirements

R1. The repository entry of `factory.yaml` accepts `commitMessage: { pattern: <string> }`. `defaults.repository` in `apps/factory/factory.defaults.yaml` has `commitMessage: {}` (no pattern) with a comment that tells how to set it. The code has no default value.

R2. The factory compiles a pattern so: it removes each `(?i)` and adds the flag `i` if it removed one. The config check refuses a pattern that does not compile, and a pattern with no capture group. The error names the key, for example `repositories[0].commitMessage.pattern`.

R3. `withPrefix(message, prefix, pattern)`: if `pattern` is null, or the first line of `message` matches it, the result is `message`. Else the result is `<prefix> ` (one space) before the first line. The other lines do not change.

R4. `taskPrefix(issue, pattern)`: a Jira issue gives its key if the key matches the pattern. A GitHub issue gives group 1 of the match of its title. No match (or an empty group 1) gives null. Example with the pattern of the issue: `TECH Bump node` → `TECH`, `[CI] Fix the build` → `[CI]`, `ABC-12 Login page` → `ABC-12`, `Fix the login` → null.

R5. When the repository has a pattern and `taskPrefix()` gives null, the poller does not start the workflow and does not start an agent. It writes one comment (GitHub issue or Jira issue) that starts with a new marker `ISSUE_TITLE_REFUSAL`. The comment has the pattern, two or three examples of a correct title, and the text "Change the title". If a comment with the marker is already on the issue, it writes no second comment.

R6. After the title changes so that it matches, the next poll starts the task.

R7. When the poller starts a task, it saves `{ pattern, prefix }` once in a new column `tasks.commit_message` (jsonb, null when the repository has no pattern; `coalesce`, as `git_author`). A story copies the value of its epic. The activities read the pattern and the prefix only from this column.

R8. The spec commit, the plan commit, the two story squash commits, the story merge title, the base merge commits of `sync.ts`, and each PR title (task, story, epic) use `withPrefix()` with the value of R7.

R9. `prTitle()` gives `<key> <title>` for Jira (no colon) and `<title>` for GitHub, then applies `withPrefix()`. With a pattern, the epic PR title of a GitHub task with prefix `TECH` is `TECH Epic: <title>`.

R10. When the task has a pattern, the agent input has `in/commit-message.json` (`{ "pattern", "flags", "prefix" }`) and `in/commit-msg` (a Node script). `scripts/setup.sh` installs the hook for `/work/repo` and for each partner checkout only when the file is there. The hook applies the rule of R3 to the message file. It also works for a merge commit.

R11. `prompts/contract/code.md` has the line "The first line of each commit message starts with `{{commitPrefix}}`." only when `commitPrefix` is set. `PromptVars` in `apps/factory/src/prompts/vars.ts` has `commitPrefix` (string, empty when the task has no pattern).

R12. After the import of the main repository bundle, the factory reads `mirror.log(repo, base, branch)`. Each commit whose subject does not match the pattern gives a blocking finding "Commit messages do not match the pattern", with the short SHA, the subject, and the pattern. The step result is then not succeeded, as for a protected file, and the factory does not push the branch. The factory does not rewrite the agent commits.

R13. `docs/DECISIONS.md`: "Issue key in the task identity" tells `<key> <title>`. A new section tells the setting, the prefix, the start check, `withPrefix()`, the hook, the check before the push, and the frozen value of R7. `README.md` has the key in the `repositories` example and in the settings table, and a note about the issue title.

## Design

```mermaid
flowchart TD
  P[Poller: triggered issue] --> M{Repository has a pattern?}
  M -- no --> S[Start task, commit_message = null]
  M -- yes --> T{taskPrefix gives a value?}
  T -- no --> C[One refusal comment, no task]
  T -- yes --> F[Save pattern and prefix in tasks.commit_message, start task]
  F --> A[Activities: withPrefix for factory commits and PR titles]
  F --> H[Agent container: commit-msg hook adds the prefix]
  H --> I[Import of the agent branch]
  I --> K{Each new subject matches?}
  K -- no --> B[Blocking finding, no push]
  K -- yes --> U[Push]
```

- New module `apps/factory/src/domain/commit-message.ts`: `compilePattern(source)` (R2), `withPrefix()` (R3), `taskPrefix()` (R4), type `CommitMessage = { pattern: string; prefix: string }`. It has no I/O, so the workflow code, the activities, and the tests can use it.
- Config: `RepoCommitMessage = z.object({ pattern: z.string().optional() }).strict()` in `config.ts`. `config-rules.ts` compiles the pattern and counts the groups (`new RegExp('|' + source).exec('').length - 1`).
- Poller: before `ensureTask()`, if `repo.commitMessage.pattern` is set, compute the prefix from the issue (`IssueRef.title`, `tracker`, `key`). With null, call `refuseTitle()`. It uses its own in-memory set and the marker, as `refuseIssue()`. Save the value with `saveTaskSettings()` (add the field) before the workflow starts.
- Migration `apps/factory/migrations/0026_task_commit_message.sql` adds `commit_message jsonb`. Old tasks keep null, so their messages do not change. `Task` gets `commitMessage: CommitMessage | null`. The story insert copies the column from the epic.
- Activities use a helper `prefixed(task, message)` = `withPrefix(message, task.commitMessage?.prefix, compiled pattern)`. The messages are computed in activities, so no replay rule changes.
- Agent input: `inputBundle()` adds the two files of R10. `setup.sh` runs `git config core.hooksPath /work/in/hooks` (the folder with `commit-msg`) in each checkout. The hook is a small `#!/usr/bin/env node` script in `apps/factory/scripts/`, read as the other factory scripts. The agent base image has Node. `prepare.sh` can run after `setup.sh` and set its own `core.hooksPath` (husky). So `prepare-run.sh` sets the hook path again after `prepare.sh`. R12 stops a commit that still does not match.
- Check before push: in `importBranches()`, for the main target, after `importBranch()`, compute `mirror.log(repo.repo, originRef(baseBranch), branch)`. Return the bad commits next to the protected files. `runStepResult` adds the finding as for `protectedFinding()`.

## Tests

- `withPrefix()`: no pattern; a match; no match; a multi-line message (only the first line changes); a pattern with `(?i)` (lower-case `tech x` matches); a merge message `Merge main into factory/12` is kept.
- `taskPrefix()`: the examples of R4 and a Jira key `PROJ-7` with and without a match.
- Config: a pattern that does not compile and a pattern with no group fail with the key name. A repository without the key gives no pattern. `config-defaults.test.ts` sees the new default.
- `prTitle()`: Jira `PROJ-7 <title>`; GitHub with no pattern unchanged; epic PR `TECH Epic: <title>`.
- Poller (`poller.test.ts`): `Fix the login` gives one refusal comment and no workflow; a second poll writes no second comment; after the title becomes `TECH Fix the login`, the workflow starts and the task has `{ pattern, prefix: 'TECH' }`.
- Activities: for a task with the title `[CI] Fix the build`, the spec commit, the plan commit, the story squash commits, the story merge title, the base merge commit, and the PR title match the pattern. With no pattern, the messages are as now (snapshot or equal strings).
- Hook: run the script on a temporary message file. `Parse empty input` → `TECH Parse empty input`. `Merge main into factory/12` is kept. With no `commit-message.json`, `setup.sh` sets no hook path.
- Step result: a bundle with a commit `wip` gives the blocking finding and the step is not succeeded. A bundle with matching commits gives no finding.
- `inputBundle()`: the two files are present only when the task has a pattern. `PromptVars` has `commitPrefix`.
- Type check, lint, all tests, and `apps/factory/test/no-comments.test.ts` pass.

## Out of scope

- A rewrite of agent commits by the factory.
- Reading the ruleset from the GitHub API.
- A check of the commits in the partner repositories before the push.
- A change of the messages of tasks that started before the change.
- Other ruleset rules (author email, branch name).
