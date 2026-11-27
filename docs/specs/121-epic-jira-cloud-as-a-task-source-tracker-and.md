## Summary

The factory takes tasks only from GitHub issues. `GitHubClient` holds the issue methods and the PR methods in one
interface, and the task identity is an issue number (`task:<repo>#<n>`, `factory/<n>`). Teams with Jira Cloud cannot
use the factory.

The solution: GitHub stays the code host. A new `Tracker` interface is the task source and the task status, with
`GitHubTracker`, `SimulatedTracker`, and later `JiraTracker`. The task identity gets a tracker and an issue key.

Order of the stories:
1. `tracker-interface`: split `GitHubClient` into `Tracker` and `CodeHost`. No change of behavior.
2. `task-issue-key` and `jira-tracker` run at the same time after story 1. The first adds the tracker and the issue
   key to the tasks, the workflow ID, the branch, and the dashboard. The second adds the Jira configuration, the Jira
   REST client, the ADF conversion, and the `JiraTracker` class with unit tests. It does not connect it.
3. `jira-wiring`: connect `JiraTracker` to the poller and the workflows (cancel, PR rounds, merge), add the checks of
   the Repositories page, and write the documentation.

```mermaid
graph TD
  A[tracker-interface] --> B[task-issue-key]
  A --> C[jira-tracker]
  B --> D[jira-wiring]
  C --> D
```

## Story 1: tracker-interface — Tracker and CodeHost interfaces

Goal: step 1 of the issue. The behavior does not change.

Changes:
- Split `GitHubClient` (`apps/factory/src/github/client.ts`) into `Tracker` (triggered issues, trigger time, issue
  snapshot in Markdown, status, comment, Repositories page checks of the source) and `CodeHost` (PRs, branches,
  reviews, merge, auth probes).
- `Tracker.setStatus` receives one of 5 statuses (`working`, `needs-you`, `failed`, `pr-ready`, `done`), not a task state.
- `GitHubTracker` does what the factory does now (labels, comments). `SimulatedTracker` for tests and the gate harness.
- The poller, `publishStatus()`, `story.ts`, `epic.ts`, `pull-request.ts`, `deps.ts`, `repo-checker.ts`, and `main.ts`
  use `Tracker` or `CodeHost`.

Acceptance:
- Existing tests and replay tests pass with no change of the expected values.
- No file outside the tracker and code host classes calls an issue method of GitHub directly.
- Type check, lint, tests, and `no-comments.test.ts` pass.

## Story 2: task-issue-key — tracker and issue key in the task identity

Goal: a task can come from a tracker that has text keys. Only GitHub creates tasks yet.

Changes:
- Migration: `tasks.tracker` (`github` | `jira`, old rows `github`) and `tasks.issue_key` (text).
- Domain: an issue reference with the tracker and the key. Workflow ID `task:jira:<key>` for Jira; the GitHub
  workflow ID and branch do not change. Jira branch `factory/<KEY>` (story and epic branches the same way). The PR
  title contains the issue key.
- Dashboard, board, reports, and the shared API show the issue key and open the issue URL.

Acceptance:
- GitHub tasks: the same workflow IDs, branches, PR titles; replay tests pass with no change.
- Unit tests: a Jira task gets `task:jira:PROJ-123` and `factory/PROJ-123`; the dashboard shows `PROJ-123` with a link.

## Story 3: jira-tracker — Jira configuration, client, ADF, JiraTracker

Goal: a tested `JiraTracker` that implements `Tracker`. It is not connected to the poller yet.

Changes:
- Config: `jira.sites.<name>` (`url`, `emailEnv`, `tokenEnv`) and `repositories[].jira` (`site`, `project`, optional
  `filter`, `statuses.trigger|review|merged`). Defaults in `defaults.repository.jira.statuses` of
  `factory.defaults.yaml` with comments. Config checks: unknown site, same site+project+filter in two repositories,
  same trigger and review status. Status names match with no difference of case.
- Jira REST client: `/rest/api/3/search/jql`, changelog, transitions, labels, comments, remote link, groups.
- ADF to Markdown (headings, lists, code blocks, links) and Markdown to ADF.
- `JiraTracker`: poll by JQL, trigger time and person from the changelog, `authors: trusted` by Jira group,
  `pr-ready` and `done` as transitions found by target status name (no request when the issue has the status already;
  empty merged: no change), `needs-you`/`failed` as labels `factory-needs-you`/`factory-failed` with one comment that
  mentions the trigger person, a remote link to the task page, comments only for spec review, failed, blocked, cancelled.

Acceptance:
- Unit tests of `JiraTracker` with recorded API responses and of the ADF conversion pass.
- Config tests for the checks and the defaults pass.

## Story 4: jira-wiring — Jira tasks end to end and documentation

Goal: a Jira repository starts tasks and gets status updates.

Changes:
- `main.ts`/poller: select the tracker for each repository; a repository with `jira` does not read GitHub issues.
  An issue in the trigger status with a task starts no second task.
- Cancel: an issue moved out of the trigger status by a person (not the bot) before the first `pr_ready` cancels the task.
- PR rounds: move the issue review → trigger and, at the next `pr_ready`, back; no Jira comment, no new task.
  `merged` moves the issue to the merged status. A closed PR with no merge changes nothing.
- Repositories page checks: token, project, the 3 statuses (error names the key), transitions trigger→review,
  review→trigger, review→merged with no required-field screen.
- Docs: `docs/DECISIONS.md` section "Jira as a task source" with the routing plan as a later stage;
  `docs/ALTERNATIVES.md` section "Jira trigger"; `README.md` Jira setup.

Acceptance:
- Tests with a simulated or recorded Jira: one task per issue, no task for an untrusted mover, cancel on move-out,
  PR round transitions with no comment, merged transition and no change when empty, other status names work.
- Type check, lint, tests, and `no-comments.test.ts` pass.
