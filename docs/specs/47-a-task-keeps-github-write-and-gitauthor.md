## Summary

**Problem**
- After the settings page changes the GitHub write switch or the commit author, a task that runs already uses the new value at its next step. It can push half of its work to GitHub, or change the commit author in the middle of a branch.
- The coding agents keep the models and the default container image of the start, so a change of these values needs a restart.

**Idea**
- When the factory starts a task, it writes the write switch and the commit author of that moment into the task row in the database. All later steps of the task read the two values from the row, not from the current configuration. The database row gives the same values at each retry and replay, so the result of a task does not depend on later changes.
- The agents read their models and their default image from the shared configuration object at each run, so the next step of a running task uses the new values.

**What the agent will do**
1. Add a database migration with two new task columns (write switch and author), and write them in the task store when the poller starts a task. A story copies the values of its epic.
2. Add a per-task view of the GitHub client in `apps/factory/src/github/github.ts` that uses the saved write switch of the task.
3. Change the task steps in `apps/factory/src/temporal/` (status, pull request, epic, spec commit, agent input) to use the per-task view and the saved author.
4. Change the agents in `apps/factory/src/agent/container-agent.ts` and `main.ts` so that they read their models and image from the current configuration at each run.
5. Add the rule and its reason to `docs/DECISIONS.md`, and add tests.

**Result**
- Write switch changed during a task: before → the task stops or starts GitHub writes in the middle; after → the task keeps the switch of its start, only new tasks use the new value.
- Author changed: before → the next commit of a running task has the new author; after → it has the old author.
- Models or default image changed: before → used only after a restart; after → used from the next agent step.

**No change**
- The merged pipeline of a running task stays as before. The poller labels and the repository checks use the current configuration. The workflow code does not change. Environment images already apply from the next step.

**Risks and assumptions**
- Tasks that started before this change have no saved values. They use the current configuration, as now.
- The values are saved when the task starts its workflow, not when the factory first sees the issue.
- A story always uses the values of its epic, because its commits go to the epic branch.

## Goal

A task keeps `github.write` and the effective Git author of its start until it ends. `claude.models`, `copilot.models`, `claude.image`, `copilot.image`, and the images of `environments` apply from the next agent step of a running task. This is the part "Tasks that run" of the epic #47.

## Current behavior

- `main.ts` makes one `GitHubClient` with `() => holder.current().github.write`. The octokit hook in `GitHubClient.client()` and the methods that check `this.write` read the current value at each request.
- The activities get `deps.config` as a getter over `holder.current()`. These places read `github.write` or `repo.gitAuthor ?? config.gitAuthor` for a task from the current configuration:
  - `temporal/status.ts` (`publishStatus`),
  - `temporal/pull-request.ts` (lines 154, 222 and the GitHub calls),
  - `temporal/epic.ts` (lines 69, 88, 119, 157, 204, 223, 254, 315 and the GitHub calls),
  - `temporal/task.ts` (`commitSpec`, the author at line 92),
  - `temporal/agent-input.ts` (`gitAuthor` at line 100).
- The `tasks` table has no column for these values.
- `main.ts` makes `new ClaudeCodeAgent(config.claude, prompts)` and `new CopilotCliAgent(config.copilot, prompts)` with the start configuration. `ContainerAgent` keeps `settings` and copies `settings.image` to `defaultImage` in the constructor. `modelFor()` reads `settings.models`. So a change of the models or of the agent image has no effect until a restart.
- `temporal/agent-step.ts` reads `deps.config.environments` at each step. The environment images already apply from the next step.

## Required behavior

- The poller saves the effective values for a task before it starts the workflow of the task: `github.write` and `repo.gitAuthor ?? config.gitAuthor` from `holder.current()`. A value that is saved already does not change (a second start after an error keeps the first value).
- A story row gets the saved values of its epic when the store inserts it.
- Each activity that writes to GitHub for a task, or makes a commit for a task, uses the saved values of the task.
- A task with no saved values (a task of an older version of the factory) uses the current configuration.
- GitHub writes that are not for a task (the poller labels, the repository checks) use `holder.current()`, as now.
- The agents read `models` and `image` of their settings from the current configuration at each run.

## Requirements

- R1. A new migration `apps/factory/migrations/0018_task_settings.sql` adds the nullable columns `github_write boolean` and `git_author jsonb` (`{"name": "...", "email": "..."}`) to `tasks`. A comment in the migration tells that null means a task from before this migration, which uses the current configuration.
- R2. `Task` (`domain/task.ts`) gets `githubWrite: boolean | null` and `gitAuthor: GitAuthor | null`. `toTask()` in `db/store.ts` maps the columns.
- R3. A new store method saves the two values for a task with `coalesce`, so that it does not change a value that is set. The poller calls it before `temporal.workflow.start()` in `poller.ts`, with the values from `holder.current()` and the repository of the task.
- R4. The insert of stories in `db/store.ts` (the `insert into tasks ... 'story'` statement) copies `github_write` and `git_author` from the epic row. A story of an epic with null values gets null values.
- R5. `GitHubClient` gets a method `withWrite(write: boolean): GitHubClient` that returns a client with the fixed write value and the same `GitHubTokens`. The octokit hook, `prAccessProblem()`, and all other `this.write` checks of the returned client use the fixed value.
- R6. A helper in `temporal/deps.ts` gives the effective values of a task: `taskSettings(deps, task)` returns `{ github, gitAuthor }`. `github` is `deps.github.withWrite(task.githubWrite)` when `githubWrite` is not null, else `deps.github`. `gitAuthor` is `task.gitAuthor ?? repo.gitAuthor ?? config.gitAuthor`.
- R7. `temporal/status.ts`, `temporal/pull-request.ts`, `temporal/epic.ts`, `temporal/task.ts`, and `temporal/agent-input.ts` use `taskSettings()` for each `github.write` check, each GitHub write for a task, and each Git author of a task. No file in `apps/factory/src/temporal/` reads `config.gitAuthor` or `repo.gitAuthor` directly after the change, except `taskSettings()`.
- R8. A test: a task starts with `github.write: true`. After `holder.replace()` with `github.write: false`, the pull request activity and `publishStatus` of the task still send their GitHub writes. A new task that starts after the change sends none.
- R9. A test: a task starts with one `gitAuthor`. After `holder.replace()` with another author, the next commit of the task (the spec commit, and `gitAuthor` of the agent input) has the old author. A new task has the new author.
- R10. A test: a task with null `github_write` and `git_author` uses the current configuration.
- R11. A test: a story gets the saved values of its epic, also after a change of the configuration.
- R12. `ContainerAgent` takes its settings as `ContainerAgentSettings | (() => ContainerAgentSettings)`. `modelFor()` and `defaultImage` (a getter) read the current settings at each call. `main.ts` gives `() => holder.current().claude` and `() => holder.current().copilot`. A test: after `holder.replace()` with a new `claude.models`, the next agent step of a running task gets the new model; the same for `claude.image`.
- R13. The workflow code (`temporal/workflows.ts`) does not read the configuration. The values come only from the task row, through activities, so a replay of a workflow gives the same result after a change. The existing replay tests pass.
- R14. `docs/DECISIONS.md` gets the rule and its reason in the section "Settings page and reload of factory.yaml". If the section is not there, add it. Change the line "The GitHub client reads `github.write` at each request." of "Factory configuration": a task uses the value of its start. Remove "the agents" from the list of values that stay as read at the start.
- R15. `pnpm build`, `pnpm lint`, and all tests pass.

## Design

```mermaid
sequenceDiagram
    participant P as Poller
    participant DB as tasks table
    participant W as Workflow
    participant A as Activity
    participant G as GitHub client
    P->>DB: save github_write and git_author (coalesce)
    P->>W: start workflow
    W->>A: step (taskId)
    A->>DB: read task
    A->>G: withWrite(task.githubWrite)
    G-->>A: client view with fixed write value
    A->>G: write for the task
```

- Save point. The poller is the only place that starts a task workflow. The values are saved there, before the start, so even the first status activity uses them. `coalesce` keeps the first value when the start fails and the poller tries again. A story is started by its epic workflow, so the story insert copies the values of the epic.
- Why the task row and not an activity result: the activities read the task row already (`requireTask`), so they need no new input. A row value is the same at each retry and replay.
- `withWrite()`. The client keeps its octokit cache per instance. The view can share the cache only if the hook does not close over `this.write` of the first client; the simplest correct way is a new `GitHubClient` with the same `tokens` and its own cache. The code step can share the octokit instances if it moves the write check out of the hook closure, but this is not required.
- `taskSettings()` returns the original client when `githubWrite` is null, so old tasks behave as now.
- Agents. `SimulatedAgent` has a fixed image and fixed models and does not change. `agent-step.ts` already reads `agent.defaultImage` and `agent.modelFor()` at each step, so a getter in `ContainerAgent` is enough. The credential variable names (`credentialEnv`) can also come from the getter; this has no other effect.
- The epic check "An epic needs GitHub writes" in `temporal/epic.ts` uses the saved value of the epic.

## Tests

- `test/store-pg.test.ts` or `test/store.test.ts`: the save with `coalesce` (R3), the story copy (R4), the mapping (R2).
- `test/poller.test.ts`: the poller saves the values before the workflow start, from the current holder (R3).
- `test/github.test.ts`: `withWrite(true)` on a client with write off sends an allowed write; `withWrite(false)` refuses it (R5).
- `test/pull-request.test.ts` and `test/activities.test.ts`: R8, R9, R10, R11 with `holder.replace()`.
- `test/container-agent.test.ts`: R12.
- The existing workflow replay tests: R13.

## Out of scope

- The settings service, the validation, the endpoints, the file save, and the history (stories `settings-apply` and `settings-save`).
- The dashboard page (story `settings-page`).
- A change of the merged pipeline of a running task.
- The other parts of the section "Settings page and reload of factory.yaml" in `docs/DECISIONS.md` (story `settings-apply`).
