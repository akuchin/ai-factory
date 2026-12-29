# Architecture

This document tells how the parts of AI Factory work together. It shows the parts, the data flows, and the life of a task.

The code is the source of truth. If this document and the code are different, the code is correct. `docs/DECISIONS.md` gives the reasons for the design.

## Terms

| Term | Meaning |
|---|---|
| Task | One GitHub issue with the label of the repository, or one Jira issue in the trigger status. The factory keeps one task for each issue. |
| Epic | A task that the split run divides into stories. The stories merge into one epic branch, and one final PR merges the epic branch. |
| Story | One part of an epic. A story is a task with no issue of its own. |
| Step | One part of the pipeline: `spec`, `plan`, `code`, `review`, `qa`, or `triage`. The state of a task can also name work of the factory with no agent, for example `sync`, `pr`, or `merge`. These are not pipeline steps. |
| Run | One execution of one step in one container. A step can have many runs, for example after **Retry**. |
| Round | One code run and the checks after it. A blocking finding starts the next round. |
| Runner | A host that starts the containers of the runs. It is local or remote through SSH (Secure Shell). |
| Workspace | The container of one run. |
| Mirror | A bare Git repository of a target repository in the data folder of the factory. |
| Checkpoint | The notes of the agent from the last successful run. The next run gets them. |
| HITL | Human in the loop. A person approves the spec or makes a decision in the dashboard. |

## System context

The factory is one Node.js process. It uses Temporal for the task workflows and PostgreSQL for its data. Only the factory talks to GitHub, Jira, Azure, and AWS. The MCP server is a separate service that reads the API of the factory.

```mermaid
flowchart LR
    person["Person<br/>dashboard user"]
    github["GitHub<br/>issues, branches, PRs"]
    jira["Jira<br/>issues, statuses, comments"]
    azure["Azure<br/>VM power, object store"]
    aws["AWS<br/>EC2 power, object store"]
    oidc["OIDC providers"]
    smtp["SMTP server"]
    models["Model providers<br/>Anthropic, OpenAI, Google,<br/>OpenRouter, GitHub Copilot"]
    client["MCP client<br/>of a person"]
    mcpremote["Remote MCP servers<br/>of the agents"]

    subgraph host["Factory host: Docker Compose"]
        factory["factory<br/>Node.js process"]
        temporal["Temporal server"]
        tui["Temporal UI"]
        mcpsrv["mcp<br/>MCP server, 127.0.0.1:8090"]
        pg[("PostgreSQL")]
        data[("factory-data volume<br/>mirrors (cache),<br/>file store")]
    end

    subgraph runner["Runner host: local or ssh://"]
        agent["Agent container<br/>Claude Code, Copilot CLI, or OpenCode"]
        cache[("Named volumes<br/>build caches")]
    end

    person -- "HTTP and SSE on 127.0.0.1:8080" --> factory
    factory -- "poll issues, push branch, open PR, labels" --> github
    factory -- "poll issues, statuses, comments" --> jira
    factory -- "start and deallocate runner VMs, branches, run logs, screenshots" --> azure
    factory -- "start and stop runner VMs, branches, run logs, screenshots" --> aws
    factory -- "login, code flow" --> oidc
    factory -- "notification email" --> smtp
    client -- "MCP over HTTP or stdio" --> mcpsrv
    mcpsrv -- "read API with the token of the user" --> factory
    factory -- "gRPC" --> temporal
    temporal --> pg
    tui --> temporal
    factory --> pg
    factory --> data
    factory -- "docker CLI: run, cp, exec, rm" --> agent
    agent --> cache
    agent -- "model calls" --> models
    agent -- "MCP calls" --> mcpremote
```

Jira, Azure, AWS, the OIDC providers, the SMTP server, and the remote MCP servers are optional.

Important rules:

- The agent container gets no GitHub token for the repositories. It gets the repository as a `git bundle` and returns its commits as a bundle. The only exception is the model token of Copilot CLI: a GitHub token with only the permission "Copilot Requests" and no access to the code.
- A runner shares no folders with the factory. Files go into the container and out of it as tar streams through `docker cp`. A local runner and a remote runner then work the same.
- All ports of the factory host use `127.0.0.1`.

## Parts of the factory process

`apps/factory/src/main.ts` starts all parts in one process.

```mermaid
flowchart TB
    subgraph proc["factory process"]
        main["main.ts<br/>start and recovery"]
        poller["Poller<br/>poller/poller.ts"]
        http["HTTP server<br/>http/server.ts, http/routes/, Fastify"]
        cmd["Commands<br/>commands/"]
        starter["Workflow starter<br/>temporal/workflow-starter.ts"]
        signals["Workflow signals<br/>temporal/workflow-signals.ts"]
        worker["Temporal worker"]
        wf["taskWorkflow<br/>temporal/workflow/task.ts"]
        adminwf["environmentCheckWorkflow,<br/>onboardingWorkflow<br/>temporal/workflow/"]
        act["Activities<br/>temporal/activities.ts<br/>agent-step.ts, task.ts, pull-request.ts"]
        pipe["Pipeline loader<br/>pipeline/load.ts"]
        mmd["Mermaid check<br/>pipeline/mermaid.ts"]
        agents["Agents<br/>ClaudeCodeAgent, CopilotCliAgent,<br/>OpenCodeAgent, SimulatedAgent"]
        pool["RunnerPool<br/>runner slots"]
        runners["Runners<br/>DockerRunner, SimulatedRunner"]
        power["Power providers<br/>AzureVmProvider, AwsEc2Provider,<br/>runner/power.ts"]
        mirror["GitMirror<br/>git/mirror.ts"]
        tracker["Tracker<br/>RepoTracker (tracker/by-repo.ts):<br/>GitHubTracker, JiraTracker, SimulatedTracker"]
        gh["CodeHost (GitHubCodeHost)<br/>code-host/code-host.ts, github/github.ts"]
        prsrc["PullRequestSource<br/>code-host/pull-request-source.ts, github/pr-source.ts"]
        boot["RepositoryBootstrap<br/>bootstrap/bootstrap.ts"]
        store["Store<br/>db/store.ts"]
        runlog["RunLogWriter, RunLogArchive<br/>events/run-log-writer.ts, run-log-archive.ts"]
        evlog["RunEventLog and Redactor<br/>events/log.ts"]
        secrets["Secrets<br/>secrets.ts"]
        holder["ConfigHolder<br/>config-holder.ts"]
        settings["SettingsService<br/>settings/service.ts"]
        checker["RepoChecker<br/>repo-checker.ts"]
        translate["Translation<br/>translation/"]
        notifier["Notifier<br/>notifications/"]
    end

    main --> poller
    main --> http
    main --> worker
    worker --> wf
    worker --> adminwf
    worker --> act
    wf -- "proxyActivities" --> act
    adminwf -- "proxyActivities" --> act
    poller --> cmd
    http --> cmd
    cmd --> starter
    cmd --> signals
    signals -- "signals" --> wf
    starter -- "start workflow" --> wf
    starter -- "start workflow" --> adminwf
    cmd --> store
    cmd --> tracker
    cmd --> gh
    cmd --> boot
    act --> pipe
    act --> mmd
    act --> agents
    act --> pool
    pool --> runners
    pool --> power
    agents --> runners
    act --> mirror
    act --> tracker
    act --> gh
    act --> prsrc
    prsrc --> gh
    act --> store
    act --> runlog
    act -- "onboarding runs" --> evlog
    main --> runlog
    runlog --> store
    runlog --> evlog
    act --> secrets
    act --> translate
    poller --> store
    cmd --> prsrc
    http --> store
    http --> boot
    http --> checker
    boot --> gh
    http --> settings
    http --> translate
    settings --> holder
    checker --> tracker
    checker --> gh
    main --> checker
    main --> notifier
    notifier --> store
    notifier -- "tasks events" --> http
```

Each part reads the configuration from `ConfigHolder`. The diagram does not show these arrows.

| Part | Job |
|---|---|
| `main.ts` | Reads `factory.yaml`, runs the database migrations, and starts the other parts in order. The start tries again only the connection to PostgreSQL. A migration error stops the start with the file name. The files in `startup/` do the steps: `runners.ts` (runners, power providers, VM state, `RunnerPool`), `cleanup.ts` (marks runs in progress as detached, removes orphan containers, and removes the containers that no step took after `reconnectSeconds`), `worker.ts` (Temporal connections and the worker), `listeners.ts` (config reload listeners the runner touch timer, and the timer of the disk cleaning), and `store.ts` (waits for PostgreSQL and applies the migrations), `docker-endpoint.ts` (stops the start when a `local` runner or a CLI translator has no Docker endpoint). `preflight.ts` is not part of the start: `check.ts` runs it as the preflight of a factory image. It loads the configuration, connects to PostgreSQL and Temporal, compares the applied migrations with the files of the image, runs the Docker endpoint check, and stops. |
| `Poller` | Runs each `pollIntervalSeconds`. For each repository, it calls the issue intake (see "Commands") and saves the poll result: the error of the intake, or none. It then calls `PrFollower` (see "Commands") for the repository. |
| `Tracker` | The source of the tasks. `RepoTracker` (`tracker/by-repo.ts`) sends each call to `JiraTracker` (`jira/tracker.ts`) for a repository with a `jira` block, else to `GitHubTracker`. It reads the issue as text, and gives the download links of its attachments (`attachmentLinks`). |
| `CodeHost` | `code-host/code-host.ts`, implemented by `GitHubCodeHost` (`github/github.ts`). The PRs, the reviews, the branches, and the files on GitHub, and the web links of a repository, a commit, and a file. The check of the trusted authors is in `code-host/trusted-author.ts`. |
| `Notifier` | `notifications/notifier.ts`. Runs one time at the start and after each `tasks` change event of the `ChangeHub`, one check at a time (an event during a check causes one more check). For each task in an attention state, or with a recorded reason, it calls `taskAttention` and records the reason with `claimReason` (one atomic statement). When the record changes to a reason that needs a person (not `stopped`) and `notifications.email` is set, it sends one plain-text email to each subscriber of the repository who has an address and can still view it (`can()` with the copy of the roles). The first start only records. A `MailSender` (`SmtpMailSender`, `nodemailer`) sends the mail. A failed send goes to the log and is not repeated. The workflow does not send email. |
| `RepoChecker` | `repo-checker.ts` has the timer, and `repo-diagnosis.ts` has the checks. Checks the repositories at the start and each `checkIntervalSeconds`, and for the "Recheck" button. A check also tests that each secret that the repository can use has its variable set or its file readable. It never reads the value. A call during a running check gets that check. |
| HTTP server | `http/server.ts` sets up Fastify and the login hooks. `http/auth.ts` keeps the session and the API token login, and `http/login.ts` has the login routes of the OIDC providers. The routes are in `http/routes/`, one module for each resource. It serves the dashboard and the API. A route checks the access and the input, calls a command, and maps the result to an HTTP status. |
| Commands | `commands/`. `TaskCommands` sends the actions of a person to the workflow as signals. `PrFollower` follows the PRs of the tasks: it sends the PR event (merge, close, reopen, new reviews of trusted authors, CI checks) and `resolveConflict` for a PR with a conflict. When no workflow runs, it sets the state of a merged, closed, or reopened PR. The comment commands keep the rules of the spec comments and translate a comment. A failure has a kind (for example conflict, bad input, or forbidden), and the route maps it to an HTTP status. `IssueIntake` reads the triggered issues from GitHub or Jira through the tracker, and syncs the label presence of the tasks. It refuses an issue of an untrusted author, and an issue with no task tag for the commit message pattern (in the title on GitHub, in the key on Jira). It reads the target branch of a new issue (a label with the prefix, or the Jira branch field), checks it against `branches` and the repository, and refuses the start with one comment when it is not correct. It creates a task, saves `tasks.target_branch`, and starts one `taskWorkflow` for each new issue. It sends `cancel` when a person moves a Jira issue out of the trigger status before the task has a PR. The onboarding commands and the environment check commands check that a run can start, save its report, and start its workflow. `commands/repository-runs.ts` has the rule that one repository has no onboarding run and environment check at the same time. |
| Workflow starter | `temporal/workflow-starter.ts` implements the interface `WorkflowStarter` of `commands/`. It starts `taskWorkflow`, `onboardingWorkflow`, and `environmentCheckWorkflow`, and tells if the workflow already runs. |
| Workflow signals | `temporal/workflow-signals.ts` implements the interface `WorkflowSignals` of `commands/`: one method for each signal that the factory sends from outside a workflow. It tells if the signal was sent or if no workflow runs. |
| Queries | `queries/`. The read services of the reports, of the repositories, and of the spec translation. The start code gives them the environment, so no route reads `process.env`. |
| `PullRequestSource` | `code-host/pull-request-source.ts`, implemented in `github/`. Watches a PR, reads the reviews of a PR round, and reads the failed CI checks of its head commit (`ciFailures`; the pure builder is `domain/ci-failures.ts`). It has a GitHub source and a simulated source. A task with no PR number gets the simulated source. |
| `taskWorkflow` | Decides the order of the steps. It has no files, no network, and no clock, because Temporal replays it after a restart. |
| Activities | Do all work with the outside world: GitHub, Git, the runners, the database, and the files. |
| Pipeline loader | Reads `.ai-factory/pipeline.yaml` from the default branch and validates it. See `docs/PIPELINE.md`. |
| `Agent` | Prepares the input files, runs the agent in the workspace, and reads the result files. |
| `Runner` | Starts, uses, and removes workspaces. |
| `RunnerPool` | Gives each run a free slot on a runner. The slot count stays in memory. |
| `DiskGuard` | Checks the free disk space of a runner host before a run, and removes old images and caches (`runner/disk-guard.ts`, `runner/docker-disk.ts`). The `RunnerPool` calls it. |
| `GitMirror` | Keeps the mirrors. It fetches, makes bundles, imports bundles, and pushes. It saves each change of a task branch in the object store and the database, and restores the local branch before each use. |
| `Store` | It makes the repositories and `Changes` on one connection pool, and keeps them (`db/store.ts`). The callers use a repository directly, for example `store.tasks`. It opens and closes the pool. |
| Repositories | One class for each aggregate in `db/`: `tasks.ts`, `stories.ts`, `runs.ts`, `spec.ts`, `comments.ts`, `prs.ts`, `runners.ts`, `repositories.ts`, `run-logs.ts` (`RunLogRepository`, the chunks of the run logs), `reports.ts`, `api-tokens.ts`, `profiles.ts`, `task-notifications.ts`. Each has its SQL and its row mappers. `cost.ts` has the SQL of the total cost of a task with its stories. |
| `Changes` | `db/changes.ts`. The only code that calls `pg_notify`. It owns `CHANGES_CHANNEL`. |
| `db/sql.ts` | The `transaction` helper, `firstRow`, and the `bigint` parser. |
| `RunLogWriter` | `events/run-log-writer.ts`. Writes the events of a run of the table `runs` (agent, baseline, and sync runs) to the database in chunks, through `RunLogRepository`. It uses `Redactor`. |
| `RunLogArchive` | `events/run-log-archive.ts`. After `run.finished`, uploads the log of the run as one file to the object store, then deletes the chunks. |
| `RunEventLog` | `events/log.ts`. Writes the events of an onboarding run to a local JSON Lines file. `Redactor`, in the same file, replaces the secret values with `***`. |
| `ConfigHolder` | `config-holder.ts`. Keeps the current configuration and the reload listeners. See "Reload of factory.yaml". |
| `SettingsService` | `settings/service.ts`. Checks, saves, and applies a text of `factory.yaml` for the settings routes and the watch. |
| Translation | `translation/`. `liveTranslator` selects the translator of the agent (a CLI translator in `translation/cli/`) or the simulated one. `translation/service.ts` translates the blocks of a spec version and keeps the cache. |
| Power providers | `runner/power.ts` makes the provider of a `power` section. `AzureVmProvider` (`runner/azure-vm.ts`) starts and deallocates an Azure VM. `AwsEc2Provider` (`runner/aws-ec2.ts`) starts and stops an EC2 instance. The `RunnerPool` calls it. |
| `RepositoryBootstrap` | `bootstrap/bootstrap.ts`. Opens the bootstrap PR. See "Git data flow". |

The dashboard (`apps/dashboard`) is a Vue application. The factory serves its built files. `packages/shared` contains the types that the factory and the dashboard both use: the task states, the event format, the API types, and the pipeline.

### Domain module

`apps/factory/src/domain/` has the business types and rules with no I/O:

- `task.ts`: `Task`, `TriggeredIssue`, `FollowedPr`, `workflowIdFor`, the PR title, and the place of the lead PR.
- `pr.ts`: the PR review, PR round, and triage types, the PR event, and the decisions of a push, of the order of the PRs, and of the comments of a conflict round.
- `pr-answers.ts`: the decisions of the answers to a PR review.
- `signal-messages.ts`: the types of the signal messages.
- `ci-failures.ts`: the summary of the CI checks and the context of the failed checks.
- `issue.ts`: `IssueRef` and `IssueSnapshot`.
- `branches.ts`: `branchFor`, `branchOf`, `epicBranchFor`, and `BOOTSTRAP_BRANCH`.
- `story.ts`: the keys and the texts of the fix and sync stories, the merge of a story PR, and the stories that a new plan removes.
- `commit-message.ts`: the commit message pattern and the task prefix.
- `onboarding.ts`: the report of a new onboarding run.
- `environment-check.ts`: the report of a new environment check.
- `spec-comments.ts`: the checks of a new spec comment and of the answers to the spec questions.
- `attention.ts`: the attention of a task (see "Attention of a task").
- `status-labels.ts`: the status labels and their colors.
- `report-facts.ts`: the rows that the "Reports" page reads.
- `simulation.ts`: the commit SHA of a simulated repository.

- `domain/` imports only `@ai-factory/shared` and other files of `domain/`. It has no index file: each user imports the file that it needs.
- Code outside `db/` imports `db/store` for `Store`. It imports `STOPPED_RUN_ERROR` and `NewRun` from `db/runs`, `CHANGES_CHANNEL` from `db/changes`, `StoredComment` from `db/comments`, and `FinishedFilter` from `db/tasks`. These are the only names that it takes from the repositories.
- Only `temporal/`, `startup/`, and `main.ts` import `@temporalio/*`.
- `commands/` imports nothing from `http/` and `temporal/`. It does not import `fastify` or `@fastify/*`. `temporal/` implements the interfaces `WorkflowStarter` and `WorkflowSignals` of `commands/`.
- `code-host/` has the interfaces of the code host. Only `github/`, `main.ts`, and `startup/` import the implementations `github/github`, `github/pr-source`, `github/tracker`, and `github/simulated-pr`. `reports/` imports nothing from `db/`. Only simulation code, `main.ts`, and `startup/` import the simulated agent, runner, and pull requests.
- The entry points `http/`, `temporal/`, `poller/`, and `startup/` are above the other folders. The other folders import nothing from them, except `commands/` (see above).
- `agent/`, `azure/`, `code-host/`, `config/`, `files/`, `git/`, `github/`, `jira/`, `net/`, `pipeline/`, and `prompts/` are the lowest folders. They import nothing from the entry points, `db/`, `commands/`, and `queries/`. The simulated PR source is the exception: it reads the store.
- `temporal/` and `poller/` import nothing from `http/` and `startup/`. `temporal/` also imports nothing from `poller/`. `http/` and `poller/` import nothing from `temporal/`.
- `noRestrictedImports` in `biome.json` checks these import rules. `noImportCycles` refuses a cycle of imports, also a cycle of types only.

## Life of a task

The workflow owns the task state. The database keeps a copy for the board, and the issue gets a status label. `packages/shared/src/states.ts` gives all states.

```mermaid
stateDiagram-v2
    [*] --> queued: issue gets the label
    queued --> spec_running: pipeline loaded
    queued --> failed: pipeline cannot load
    queued --> stopped: Stop
    spec_running --> stories_running: plan of an epic approved with no person
    spec_review --> stories_running: Approve the plan of an epic
    stories_running --> epic_blocked: story not merged, sync problem
    epic_blocked --> stories_running: Skip, Restart, sync actions
    epic_blocked --> spec_running: Replan
    stories_running --> spec_running: Replan
    stories_running --> pr_checks: all stories merged, final PR
    stories_running --> pr_ready: final PR, no CI checks
    spec_running --> spec_running: Mermaid error, one automatic fix
    spec_running --> spec_review: approval manual, or open questions
    spec_running --> coding: approval auto, or no open questions
    spec_review --> spec_running: Request changes
    spec_review --> coding: Approve or timeout, spec committed
    coding --> coding: check or protected file finding, sync problem
    coding --> needs_spec_change: agent reports blocked
    needs_spec_change --> spec_running: Change the spec
    needs_spec_change --> coding: Continue with an instruction
    coding --> reviewing: code run succeeded
    reviewing --> coding: blocking finding, round below the limit
    reviewing --> coding: no blocking findings, step sync
    coding --> pr_checks: sync clean, push
    coding --> pr_ready: sync clean, push, no CI checks
    coding --> merged: story merged into the epic branch
    coding --> spec_running: PR round, route spec
    reviewing --> pr_checks: round limit, draft PR
    reviewing --> pr_ready: round limit, draft PR, no CI checks
    pr_checks --> pr_ready: checks passed, timeout, or failure with no CI round
    pr_checks --> coding: failed check, CI round
    pr_checks --> coding: Request changes, PR round
    pr_checks --> stories_running: PR round or CI round of an epic
    pr_checks --> merged: merge
    pr_checks --> pr_closed: close with no merge
    pr_ready --> coding: Fix checks, CI round
    pr_ready --> coding: Request changes, PR round
    pr_ready --> coding: conflict round
    pr_ready --> stories_running: PR round, CI round, or conflict round of an epic
    pr_ready --> failed: review above maxPrRounds
    pr_ready --> merged: merge
    pr_ready --> pr_closed: close with no merge
    pr_closed --> pr_checks: reopen
    pr_closed --> pr_ready: reopen, no CI checks
    pr_closed --> merged: merge after the close
    pr_closed --> [*]: no reopen in prClosedDays
    merged --> [*]

    spec_running --> failed
    coding --> failed
    reviewing --> failed
    spec_running --> stopped: Stop
    coding --> stopped: Stop
    reviewing --> stopped: Stop
    failed --> spec_running: Retry
    failed --> coding: Retry
    stopped --> coding: Retry
    cancelled --> [*]
```

Notes:

- **Retry** starts the failed or stopped step again from the last checkpoint. The diagram shows only some of these transitions.
- **Cancel** moves each state that is not final to `cancelled`. The diagram does not show these transitions.
- The states `stories_running` and `epic_blocked` are only for an epic. The diagram shows the epic path only in short. See "Life of an epic".
- "No CI checks" in the diagram means `prChecks: off`, a story, or a PR with no check at the first read. In the other cases, each push and each reopen go to `pr_checks` first. See "CI checks after a push".
- After the review and QA with no blocking finding, the state is `coding` again with the step `sync`: the factory merges the base branch before the push. A draft PR at the round limit has no sync.
- With `baselineCheck: true`, the check of the base commit starts together with the first spec run, and does not change the state. The first code step starts with the step `baseline` in the state `coding`: it waits for this check and reads its result. A failed base commit puts the task in `failed`. A check that cannot run also puts the task in `failed`, and stores no result.
- The triage of a PR round runs in the state `coding`. When the reviewer writes `factory: spec`, the factory skips the triage, and the task goes from `pr_ready` or `pr_checks` to `spec_running`.
- A conflict round starts from `pr_ready` when the PR has a conflict: after **Resolve conflicts**, or after the signal of the poller when `prConflict` is `auto`.
- The review step and the QA step run at the same time in the state `reviewing`.
- The limits `maxFixRounds` and `maxSpecChanges` come from the pipeline. See `docs/PIPELINE.md`.
- The workflow resolves the saved pipeline with `resolvePipeline()` (`packages/shared/src/pipeline.ts`). The result has all values, also for a task that was saved before a setting existed. The agent step resolves its step with `resolveStep()`, because Temporal can retry an old activity with an old input.

### Attention of a task

Each task state maps to one status: `active`, `waiting_human`, `failed`, or `done`. For a task that waits for a person, the factory gives the attention: one reason and up to 10 short detail lines. `GET /api/tasks/:id` sends it. The lists of tasks do not send it.

- `spec_review`: the open questions of the newest spec version, else the version that waits for the approval.
- `needs_spec_change`: the problem reports with no decision.
- `pr_ready`: the blocking findings of the newest review and QA runs of the newest PR round, else the PR link.
- `failed`, `stopped`, `epic_blocked`: the error or the note of the task.

### Actions of a person

The dashboard sends each action to the HTTP API. The API sends a signal to the workflow.

```mermaid
sequenceDiagram
    actor P as Person
    participant D as Dashboard
    participant H as HTTP API
    participant T as Temporal
    participant W as taskWorkflow

    W->>T: start activity runBaselineCheck with early, beside the first spec run
    P->>D: Approve spec v2
    D->>H: POST /api/tasks/:id/spec/approve
    H->>T: signal approveSpec with version 2
    T->>W: deliver the signal
    W->>W: accept only in spec_review
    W->>T: start activity commitSpec
    W->>T: start activity runBaselineCheck, before the first code run: it waits for the early check
    W->>T: start activity runAgentStep for code
```

| Action | API | Signal |
|---|---|---|
| **Stop** | `POST /api/tasks/:id/stop` | `stop` |
| **Retry** | `POST /api/tasks/:id/retry` | `retry` |
| **Cancel** | `POST /api/tasks/:id/cancel` | `cancel` |
| **Approve** | `POST /api/tasks/:id/spec/approve` | `approveSpec` |
| **Request changes** | `POST /api/tasks/:id/spec/request-changes` | `requestChanges` |
| **Change the spec**, **Continue** | `POST /api/tasks/:id/problem/resolve` | `resolveProblem` |
| Answers to the spec questions | `POST /api/tasks/:id/spec/answers` | `approveSpec` when all answers are the recommended options and no comment is open, else `requestChanges` |
| **Resolve conflicts** | `POST /api/tasks/:id/resolve-conflicts` | `resolveConflict` with the source `person` |
| **Fix checks** | `POST /api/tasks/:id/fix-checks` | `fixChecks` |
| Epic actions: **Skip**, **Restart**, **Replan**, the sync actions | `POST /api/tasks/:id/epic/action` | `epicAction` |

The poller sends three signals with no person: `prEvent` (merge, close, reopen, new reviews), `resolveConflict` with the source `poller`, and `cancel` for a Jira issue that a person moved out of the trigger status.

The workflow refuses an approval of an old spec version.

### Spec review loop

Each spec run starts in a new container. No container runs during the review.

```mermaid
sequenceDiagram
    participant P as Person
    participant F as Factory
    participant R as Runner
    F->>R: Start container (issue text)
    R-->>F: spec v1, checkpoint v1
    F->>R: Remove container
    Note over P,R: Review. No container runs.
    P->>F: Comments, then "Request changes"
    F->>R: Start container (spec v1, comments, checkpoint v1)
    R-->>F: spec v2, replies, checkpoint v2
    F->>R: Remove container
    P->>F: Approve spec v2
    F->>R: Start container for the code step (spec v2, checkpoint v2)
```

- The first run gets the issue text. The factory checks the Mermaid syntax, then saves spec version 1, the checkpoint, and the commit of the default branch that the agent examined.
- In the state `spec_review`, the factory adds a comment with the link `<task page>#spec` to the issue.
- A revision run can start on a different runner. Its input is the issue text, the last spec version, the open comments with their blocks, and the last checkpoint (`/work/in/notes.md`). If the default branch has new commits, `/work/in/spec-base.txt` gives the commit of the last spec version and the current commit.
- The agent writes the new spec, a reply to each comment, and new notes (`/work/out/notes.md`).
- If a run fails or goes above a limit, the factory saves nothing from it.

### Spec comments

- `splitBlocks()` in `packages/shared` splits the spec into blocks: a heading, a paragraph, one list item, a table, a code block, a Mermaid diagram, a quote, or an HTML block. A comment on a diagram refers to the full diagram.
- The block ID is the block number and a hash of the block text. The comment keeps the block text and the source line range of the block.
- A general comment has an empty block ID and an empty block text. The agent treats it as a comment on the whole spec.
- The comment states are `open`, `answered`, and `resolved`.
- "Request changes" writes all open comments to `/work/in/comments.json`: the ID, the author, the block text, and the comment text. The agent writes `/work/out/replies.json` with one reply for each comment. The comments then get the state `answered`.
- A block of a new version is "changed" when its hash is not in the previous version.
- The author of a comment is `you` in the login mode `none`. The author of an automatic comment is `factory`.
- A comment in a review language keeps the original text and its language. The agent gets only the English text.

### Translation of the spec

- After the state `spec_review`, the activity `translateSpec` translates the text blocks, the agent replies, and the open questions of the version. It does not translate `code` and `mermaid` blocks. The activity has one attempt.
- The table `spec_translations` is the cache, with the key `(block_hash, lang)`.
- `GET /api/tasks/:id/spec/:version/translation?lang=<code>` gives `hash -> text`, and translates the missing blocks. When the translator fails, it gives the cached part. A language that is not a review language of the repository gives 400.
- `POST /api/tasks/:id/comments/translate` translates a new comment to English and saves nothing.
- A CLI translator runs `docker run --rm -i --init` with the image of the agent of the task repository (`image` of the agent in `claude`, `copilot`, or `opencode`). No runner of the pool takes part. Before it, `translation/cli/tools.ts` installs the agent CLI on the Docker host of the factory, with the same tool cache, locks, and installer as a run. The container and the volume have the label of a run, and the translator removes them after the call. The prompt, the glossary, and the blocks go through stdin, all blocks of one version in one call. The answer must be one JSON array. Other text makes the call fail. A bad element is ignored, and its block stays in English. A container that runs longer than `translation.maxSeconds` is stopped.
- In a `revise` or `replan` spec run, the factory translates each open comment that is not translated yet, before it reads the comments. On failure, the comment stays untranslated, and the run continues.

### Problem in the spec

The code agent can find a conflict with the approved spec.

- A small difference: the agent continues and adds the difference to a list. The PR shows the list in the section "Differences from the spec".
- A blocking problem: the agent pushes its commits, writes `/work/out/problem.md` (the requirement, the reason, the related code, and a proposed spec change), and returns the outcome `blocked`. The task goes to `needs_spec_change`. The factory adds a comment with the link `<task page>#problem` to the issue.
- **Change the spec**: a spec run gets the last spec, the problem report (`/work/in/problem.md`), and the checkpoint. The usual review follows. After the approval, the code step continues on the same branch.
- **Continue**: the code step continues with the instruction of the person in `/work/in/instruction.md`. The PR shows the instruction in "Differences from the spec".
- **Cancel**: the factory ends the task. The branch stays.

### Life of an epic

An epic starts from the split run of a task. If the plan has more than one story, the task becomes an epic, and the same workflow continues with the epic steps.

An epic uses the task states:

| State | Label | Meaning |
|---|---|---|
| `queued` | `factory-working` | The workflow loads the pipeline. |
| `spec_running` | `factory-working` | The plan step writes the plan. |
| `spec_review` | `factory-needs-you` | The plan waits for a person. |
| `stories_running` | `factory-working` | Stories run. |
| `epic_blocked` | `factory-needs-you` | A story ended with no merge, the sync with the default branch has a problem, or no story can start. |
| `pr_checks` | `factory-pr-checks` | The final PR is open and the factory waits for its CI checks. |
| `pr_ready` | `factory-pr-ready` | The final PR is open. |
| `pr_closed` | `factory-done` | The final PR is closed with no merge. A reopen in `prClosedDays` continues the epic. |
| `merged` | `factory-done` | The final PR is merged. |
| `failed` | `factory-failed` | An activity of the epic failed after all retries, for example the start of the epic branch or the final PR. **Retry** runs it again. |
| `cancelled` | `factory-done` | A person cancelled the epic. |

Data and workflows:

- An epic and a story are rows in `tasks` with the `kind` `epic` or `story`. A story has its epic, its story key, the story of the plan, and the epic branch as its base branch. It copies the issue key, the GitHub write setting, the Git author, the commit message pattern, and the branch prefix from its epic.
- The epic runs inside `taskWorkflow` (`runEpic` in `temporal/workflow/epic.ts`). The poller starts only `taskWorkflow`. When the split run gives more than one story, the same workflow continues as the epic.
- The epic starts each story as a child `taskWorkflow`. The workflow ID of a story is `<workflow ID of the epic>/<key>`. The child result tells the epic about the merge. The poller does not start the stories.
- An epic needs `github.write: true`, because the stories start from the epic branch on GitHub. With `github.write: false`, the activity `startEpic` fails.
- The epic branch is `<prefix>/epic-<key>`. After the plan approval, the factory creates it from the target branch (or keeps the remote branch) in each repository of the task. The target branch of the main repository is the target branch of the epic task (else the default branch). The target branch of a `with` repository is its `branch` in `factory.yaml` (else its default branch). A story copies the target branch of its epic. The sync of the epic branch merges the target branch, and the final PR goes to it. When `commitSpec` is `true`, it commits the plan file in the main repository. It pushes the epic branch, then creates the story rows.
- The task has a base branch. The preparation, the push, the sync, and the PR step use it. A usual task has the default branch, and a story has the epic branch. The bundle of a story also has the default branch, because a sync story merges it.

The plan:

- The plan step writes `/work/out/plan.md` and `/work/out/plan.json`. `plan.md` starts with a short "## Summary" and has a Mermaid graph of the stories. `plan.json` has the stories: `key`, `title`, `body`, `acceptance`, `dependsOn`, `areas`, and optional `repos`. `prompts/contract/plan.md` gives the format.
- The factory refuses an incorrect `plan.json`: no story, more than `epicPlan.maxStories` stories, a wrong or duplicate key, a reserved key (`sync`, `plan`, `fix-<n>`, `sync-<n>`: the epic workflow uses them for its own items and follow-up stories), an unknown key in `dependsOn`, or a cycle. The run fails, and **Retry** starts it again.
- The spec agent of a story gets `/work/in/epic.json`: the epic, the key of the story, and each story with its title, dependencies, areas, state, PR, and the "Summary" of the spec of a merged story.

The stories:

- The next stories start when all their dependencies are merged or skipped, no running story has a common area, and fewer than `epic.maxParallelStories` stories run.
- A story merges into the epic branch when the check passes and review and QA have no blocking finding. With `epic.storyPr: on_problem`, the factory makes one squash commit from the story branch of its mirror on top of the epic branch, and pushes the epic branch with a lease. The story branch does not go to GitHub. Only a story with open blocking findings at the round limit gets a draft PR to the epic branch and waits for a person. With `always`, each story gets a PR, and the factory merges the story PR through the GitHub API.
- A failed or stopped story waits in its own state, with **Retry** on its task page. The epic stays in `stories_running`, and the board shows the story in "Needs you".
- A story that ends with an error, a cancel, or a closed PR with no merge puts the epic in `epic_blocked`. If no remaining story can start because each one depends on a story that is not in the plan (after **Replan**), the epic also goes to `epic_blocked`.
- The epic accepts an action only in `stories_running` and `epic_blocked`. The actions:
  - **Skip** (`skip`): the epic counts a story that is not running and not merged as done. The stories that depend on it can start.
  - **Restart** (`restart`): starts a blocked story again.
  - **Retry sync** (`retry_sync`): a person fixed the conflict on the epic branch by hand. The factory runs the sync of the epic branch with the default branch again.
  - **Resolve by agent** (`resolve_sync`): creates the story `sync-<n>`. Its agent merges the default branch into the epic branch.
  - **Replan** (`replan`): see below.
- **Replan** runs the plan step in the mode `replan`. The agent does not change a story that is merged, running, or skipped. After the approval, the factory updates the stories that did not start, adds the new stories, and removes the stories that did not start and are not in the new plan. The fix and sync stories stay.
- **Cancel** of the epic cancels each running story.

The final PR:

- When all stories are merged or skipped, the factory syncs the epic branch with the default branch, then opens a PR from the epic branch to the default branch. Each `with` repository with new commits gets its own final PR. With no new commit in any repository, no final PR opens. The first of these PRs has the section "Evidence" with the evidence and the screenshots of the merged stories. The activity that writes a PR body uploads its screenshots to GitHub (`temporal/screenshots.ts`): as an attachment, or on the branch `<prefix>/assets` when GitHub refuses the attachment.
- A "Request changes" review of the final PR starts a PR round of the epic. The factory syncs the epic branch and makes the story `fix-<round>` with the remarks as its text. After its merge, the factory updates the final PR, answers the reviews, and requests the review again.

### CI checks after a push

With `prChecks` not `off`, `followPr` puts the task in `pr_checks` after each push of a task PR or of the final epic PR. The workflow first reads the checks once (`hasNoPrChecks`): no check gives `pr_ready` at once. A failed read sends no result: the task stays in `pr_checks`. The poller reads the PR in the state `pr_checks`: `PullRequestSource.checks` reads the check runs and the commit statuses of the head commit of each PR (the same reads and the pure `summarizeChecks` as for the failure text), and the poller sends the event `checks` (`passed`, `failed`, `pending`, `none`, with the names) when it differs from the last one that it sent for the task, the PR round, and the head commit. With no running workflow, the poller sends nothing. The workflow holds the two timers (`prChecksNoCheckMinutes`, `prChecksTimeoutMinutes`), so a restart does not reset them. A failure with `auto` returns `{ ci }` to `prRoundsStep` (or to `runFinalPr` for an epic). The activity `startCiRound` reads the failure text, saves a `pr_rounds` row with `kind = 'ci'`, and clears the mark `tasks.pr_checks_failed`. The code step reads the text as `/work/in/ci-failures.md`. The patch id `pr-checks` keeps the old behavior for the histories from before.

### CI checks in a PR round

At the start of a PR round, `startPrRound` reads the stored pipeline of the task. With `prChecks` not `off`, it calls `PullRequestSource.ciFailures`. The source reads the head SHA of each PR, the check runs, the commit statuses, and, for the failed check runs, the annotations and the log of the GitHub Actions job (GET requests only). The pure function `buildCiFailureContext` makes the size-limited Markdown. The store saves it in `pr_rounds.ci_failures`. `collectInputs` gives it to the triage step and the code step as `/work/in/ci-failures.md`, and `saveTriage` changes the route `reply` to `code`.

## One agent run

The activity `runAgentStep` executes one run. The sequence is the same for each step. The table `ROLE_INPUTS` in `temporal/role-inputs.ts` tells the inputs of each role.

```mermaid
sequenceDiagram
    participant W as taskWorkflow
    participant A as runAgentStep
    participant K as Tracker
    participant M as GitMirror
    participant P as RunnerPool
    participant R as Runner
    participant C as Agent container
    participant S as Store

    W->>A: step, round, findings
    A->>K: read the issue text and comments, GitHub or Jira
    A->>S: startRun
    A->>M: fetch, then bundle of base and task branch
    A->>P: acquire a slot, heartbeat while waiting
    Note over A,R: the setup limit of the runner (setupMinutes) starts
    opt the issue has attachments, and this is not a reconnect
        A->>K: attachmentLinks: short-life links
        A->>A: download from the file hosts, with no credentials
    end
    A->>S: read the tool locks
    opt a tool with no lock
        A->>R: lockTools: mise lock in a short container
        A->>S: save the new tool locks
    end
    A->>R: start workspace with image, env, volumes, tools
    opt a dockerfile, and the image is missing or too old
        Note over A,R: the setup limit and the step limit stand still
        R->>R: docker build, one for all runs that wait
        Note over A,R: the limits continue
    end
    R->>R: installer: tools into the tool cache, copy into the run volume
    A->>R: copyIn /work/in: prompt, bundle, notes
    R->>C: setup.sh: checkout /work/repo
    Note over A,R: the setup limit ends
    A->>R: copyIn the secret files of the step
    R->>C: prepare script of the project, not in the plan and triage steps
    R->>C: agent command: claude, copilot, or opencode
    C-->>A: stream events to the run log (PostgreSQL)
    R->>C: finish.sh: commit and make branch.bundle, code step only
    A->>R: copyOut /work/out
    A->>A: check the screenshots of the evidence and keep them, code and QA steps
    A->>R: run the check of the project, code step only
    A->>R: remove workspace
    A->>P: release the slot
    A->>M: import branch.bundle, code step only
    A->>S: finishRun with outcome, findings, usage
    A-->>W: StepResult
```

Each role group has its own step input and step result type in `temporal/deps.ts`: spec, plan (spec fields and `planStories`), code, triage, and `BaseStepInput` or `CheckStepResult` for review and qa. All have a common part. The role fields are optional, because an old or a failed result can miss them. The stored JSON has no role field: the workflow knows the role from the step that it starts.

`temporal/step-roles.ts` has the input builders (`specInput`, `planInput`, `codeInput`, `baseInput`), the result readers (`readSpec`, `readPlan`, `readCode`, `readTriage`) with the fallback values, and the role checks (`isSpecInput`, `isPlanInput`, `isCodeInput`) that the activity uses. It imports only types, so the workflow bundle can load it.

The files of a run:

| Path in the container | Content |
|---|---|
| `/work/in/prompt.md` | The prompt of the step. |
| `/work/in/repo.bundle` | The base branch and the task branch. |
| `/work/in/with/<path>.bundle` | The other repositories of the task, if the task has them. |
| `/work/in/notes.md` | The checkpoint, if it exists. |
| `/work/in/attachments/<n>.<ext>` | The attachments of the issue (images and all other files), if it has attachments. `temporal/issue-attachments.ts` downloads them when it prepares the run, and `issue.md` has their paths. A file with no extension is `<n>`. |
| `/work/in/comments.json` | Spec step: the open comments with their blocks. |
| `/work/in/problem.md` | Spec step: the problem report for **Change the spec**. |
| `/work/in/spec-base.txt` | Spec step: the old and the new commit of the default branch. |
| `/work/in/instruction.md` | Code step: the instruction of a person for **Continue**, or the reason of a conflict round. |
| `/work/in/check.sh` | Code step: the check script from the default branch. |
| `/work/in/pr-review.json` | Triage, spec, and code steps: the remarks of the PR round. After the triage, each remark has `kind` and `reason`, and the file can have `sync`. |
| `/work/in/pr-tests.json` | QA step: the `test` remarks of the PR round. |
| `/work/in/ci-failures.md` | Triage and code steps of a PR round with failed CI checks: the failed checks of the head commit, cut to a fixed size. |
| `/work/in/epic.json` | Spec step of a story: the epic and the state of each story. |
| `/work/in/commit-message.json`, `/work/in/hooks/commit-msg` | Each step with a repository: the commit message pattern and its hook. Only when the task has a pattern. |
| `/work/repo` | The checkout of the main repository. |
| `/work/out/spec.md` | The spec. Only the spec step writes it. |
| `/work/out/plan.md`, `/work/out/plan.json` | The plan of an epic. Only the plan step writes it. |
| `/work/out/findings.json` | The findings of the review step and the QA step. |
| `/work/out/replies.json` | Spec and code steps: one reply for each comment or thread. |
| `/work/out/problem.md` | The problem report when the code step returns "blocked". |
| `/work/out/triage.json` | Triage step: the kind, the reason, and the reply of each remark. |
| `/work/out/evidence.md` | Code and QA steps: the evidence of the checks. Optional. |
| `/work/out/screenshots/` | Code and QA steps: the images that the evidence refers to. Optional. At the end of the run, the factory checks them and keeps them in the object store, with the key `screenshots/<task>/<sha256>.<ext>`. |
| `/work/out/check.json` | The check script: optional findings. |
| `/work/out/branch.bundle` | The new commits of the task branch. |
| `/work/out/notes.md` | The new checkpoint. |

Error handling:

- An agent failure is a result, not an error. The workflow shows `failed` and waits for **Retry**.
- An infrastructure error of a run (for example, the runner or Docker does not answer) ends the run as `failed` with the error type `InfrastructureError`. Temporal does not retry it. The workflow starts the activity again after 10 s and then after 60 s. After the third error, the task goes to `failed`. Each call of a step has its own count, also each of the parallel steps, and **Retry** makes a new call. This applies to the agent steps, the sync of a task branch or an epic branch, and both baseline checks. After the third error, the early baseline check ends with no effect on the task, and the gate runs its own check. **Stop** and **Cancel** end a pause at once.
- Temporal retries the activity after a shutdown of the worker or a lost heartbeat. These attempts have their own limit (10, and 3 for the early baseline check) and do not count as infrastructure errors.
- A setup of a workspace that does not end in the limit of the runner, or a build of an image that is above its limit, ends the run as `failed` with the error type `SetupLimit`. Temporal does not retry it. The workflow starts the activity of an agent step, a sync of a task branch, a sync of an epic branch, or the baseline check of the gate one more time. The early baseline check does not start again, and a task with no early check does not start its baseline check again. A second limit puts the task in `failed`. A removal of containers after this limit or after a failed start has a limit of 60 s.
- The activity sends a heartbeat every 2 seconds until it returns, also while it saves the result. **Stop** gets to the run with the next heartbeat. The time limit of the step covers only the agent and the check, not a build of an image.
- The git activities (`openPullRequest`, `startEpic`, `mergeStoryBranch`, `openEpicPr`, `commitSpec`) and the sync activities send a heartbeat the same way (`withHeartbeat`). The workflow runs the git activities with a limit of 15 minutes, so a slow push ends in one attempt, and a lost worker shows after 15 seconds.

### Docker in a run

With `docker: true` in the environment template, the Docker runner makes a network for the run and starts a `docker:dind` sidecar container in it, with the network alias `docker`. The workspace joins the network and gets `DOCKER_HOST=tcp://docker:2375` and `TESTCONTAINERS_HOST_OVERRIDE=docker`. The removal of the run deletes the workspace, the sidecar with its volume, and the network. The cleanup at the start also finds a network with no container.

### Image of an environment

A template with `dockerfile` has no image name in `factory.yaml`. `workspace-spec.ts` makes the name `ai-factory-env-<template>:<hash of the text>` and puts the text and the limits of `imageBuild` in the workspace spec. Before the installer, the Docker runner (`runner/docker-image-build.ts`) inspects this name on its host:

- A missing image is built. The Dockerfile goes to `docker build` through stdin, with no context, and with only the variables of the Docker client.
- An image older than `maxAgeDays` (label `ai-factory.built-at`) is built again with no cache. If this fails, the run uses the old image, and the factory does not try again for 24 hours.
- Runs that need the same name on the same host share one inspection and one build. The build stops only when no run waits for it.
- After a build, the runner removes the older images of the template that no container and no starting run uses.

The containers of a built image start with `--pull=never`. During a build, the setup timer and the step timer of the run stand still. The heartbeat keeps the paused time, so a reconnect does not count it. The limits of the Temporal activities keep space for the largest build limit.

### Disk space of a runner host

All runners with the same `host` share one state in `DiskGuard`.

- `RunnerPool.acquire` takes the slot and then waits for the check of the host. With too little space, it gives the slot back and looks for another runner. A reconnect to a run skips the check.
- This check can run next to other runs. Thus it removes only images and caches that no container uses. `ImageBuilds` protects the image of a run that starts.
- `RunnerPool.keepDisks` runs each minute. It removes the left containers of tasks only when no runner of the host has a run or a detached run. During this time, the pool gives no slot on the host and does not stop its VM.
- The containers of the translator have no label `ai-factory.task`, so the removal does not touch them.
- When the disk of an idle runner on demand stays full after this removal, the pool stops the VM and gives an error to the waiting runs, as for a VM that does not start.
- A check that fails does not stop a run.

### Tools of a run

The workspace spec has the agent CLI and the tools of the environment (`workspace-spec.ts`). Only an agent with no `tools` (the simulated agent) in an environment with no `tools` has no installer. Before the workspace starts, the agent step activity reads the current lock of each pair (tool, version text) from the table `tool_locks`. For a pair with no lock, it runs `mise lock` for `linux-x64` and `linux-arm64` in a short container of `toolcache.image` on the runner of the run (`Runner.lockTools`), and inserts the result (the first writer wins; a lock never changes here). It makes the text of a `mise.lock` for exactly the tools of the run. Then the Docker runner:

1. Reads `PATH` of the image of the workspace in a short container of this image. The pull policy of the runner applies, and a built image is never pulled.
2. Makes the volume `<container>-tools` with the labels of the run.
3. Runs the installer container `<container>-tools` of `toolcache.image` as root, with the tool cache volume on `/opt/mise` and the run volume on `/out`. The container gets `mise.toml` and the lock text in variables, writes them in the project folder `/tmp/factory-tools`, and sets `MISE_LOCKED=1`. With a `flock` on the cache, it runs `mise install`, copies the folder of each tool (and the links of mise to it) to the same path in `/out`, and prints the bin paths and the variables of the tools as JSON.
4. Starts the workspace with the run volume on `/opt/mise`, so each path stays the same, and with `PATH` (the tool paths before the image path) and the tool variables.

The removal of the run deletes the volumes with the label of the run. The cleanup at the start also finds a volume with no container. The run log has one line `Installed <tool> <version> (<checksum>)` for each tool. A failed installation fails the start of the run with the last lines of the installer. A checksum that does not match, or a missing lock entry, fails it with an error that names the tool and links to `/settings/tools`.

## Git data flow

The factory keeps the GitHub token. The container works only with bundles.

```mermaid
flowchart LR
    gh["GitHub repository"]
    subgraph f["factory"]
        mir[("Mirror (cache)<br/>data/repos/owner__name.git")]
        rec[("saved_branches<br/>commit of each branch")]
        obj[("Object store<br/>branches/.../sha.bundle")]
    end
    subgraph c["Agent container"]
        inb["/work/in/repo.bundle"]
        repo["/work/repo<br/>branch factory/issue"]
        outb["/work/out/branch.bundle"]
    end

    gh -- "1. fetch with token" --> mir
    mir -- "2. git bundle, copyIn" --> inb
    inb -- "3. checkout" --> repo
    repo -- "4. agent commits" --> outb
    outb -- "5. copyOut, import" --> mir
    mir -- "6. push and open PR<br/>only if github.write is true" --> gh
    mir -- "save after each change:<br/>bundle, then record" --> obj
    mir -- "save" --> rec
    obj -- "restore before use" --> mir
    rec -- "restore before use" --> mir
```

- A task has an optional target branch (`tasks.target_branch`). `baseOf()` gives it for the main repository of a task that is not a story: the task branch starts from it, the sync merges it, and the PR goes to it. With no value, the default branch is the base.
- The task branch is `<branchPrefix>/<key>` (`factory/<key>` by default). The key is the GitHub issue number or the Jira key. The branch exists in the mirror before the first push. The next runs of the task get it in the bundle.
- With `history: shallow`, the container gets a shallow bare repository in a tar file in place of the bundle.
- If the agent leaves changes that it did not commit, the finish script commits them.
- With `github.write: false`, the branch stays in the object store and the mirror. The factory does not change GitHub.
- After each change of a task branch, the mirror puts a bundle of the commits that GitHub does not have in the object store (`branches/<owner>/<name>/<branch>/<sha>.bundle`), writes `saved_branches`, and deletes the previous bundle. A branch with no own commits has a record and no bundle.
- Before each use of a task branch, the saved commit wins over the local branch. The mirror gets the missing commits from the bundle and from GitHub. With no record and no `head_sha`, there is no task branch.
- A branch that cannot be restored gives the permanent failure `BranchRestoreFailure`: the task goes to `failed`, and **Retry** tries again. An error of the store or of GitHub is repeated.
- A change in `.ai-factory/` or `.github/workflows/` is a blocking finding.
- The factory removes `Co-authored-by` lines from the commits of the agent.

### Bootstrap PR

The bootstrap PR adds a start version of `.ai-factory/` to a repository that has no `.ai-factory/pipeline.yaml`. `RepositoryBootstrap` (`bootstrap/bootstrap.ts`) makes it. It does not use the mirror or a runner.

- An admin starts it from the "Repositories" page: `POST /api/repositories/:owner/:name/bootstrap`. `GET` on the same path gives the open bootstrap PR.
- It needs `github.write: true`. If the default branch already has `.ai-factory/pipeline.yaml`, it does nothing. If a bootstrap PR is open, it gives that PR.
- It sets the branch `ai-factory/bootstrap` to the tip of the default branch, commits the template files through the Git Data API of GitHub, and opens a PR to the default branch. The template `check.sh` fails until a person completes it.
- The GitHub client writes files through the Git Data API only to the branch `ai-factory/bootstrap`, and refuses each other branch.
- The factory never merges the bootstrap PR. Calls for one repository run one after the other.

### Onboarding run

With `mode: "agent"`, the same route calls the onboarding commands (`commands/onboarding-commands.ts`), which start `onboardingWorkflow` with the ID `onboarding/<owner>/<name>`. It is not a task: it has no row in `tasks` or `runs`. The table `onboarding_runs` has one row for each repository: the state (`running`, `passed`, `unresolved`, `error`), the report (`OnboardingReport`, part of `RepositoryDto`), and the last files of the agent (`files`, not part of any answer). The workflow history has only results, the commit SHA, and short reasons.

| Activity (`temporal/onboarding.ts`) | Work |
|---|---|
| `runOnboardingAgent` | Takes a runner slot, runs the agent of the `code` step with the role `onboarding` on the default branch, validates its files (`bootstrap/proposal.ts`), and saves them. The events go to `<dataDir>/onboarding/<runId>.jsonl`. One attempt. |
| `commitOnboardingFiles` | Sets `ai-factory/bootstrap` to the tip of the default branch and commits the files. It refuses when the default branch has a pipeline. |
| `runOnboardingSmoke` | Runs the environment check of the bootstrap branch, with no secrets. A round passes only with the state `passed`, an `ok` check step, and the commit of the round. One attempt. |
| `openOnboardingPullRequest` | Makes the body (`bootstrap/pr-body.ts`) and opens a PR, or a draft PR when no round passed. With no commit in the run, there is no PR. |
| `failOnboarding` | After a failed activity: the state `error`, also for a running environment check of this run. |

The phases of a running report are `agent`, `commit`, `smoke`, and `pr`. The start of an onboarding run, the template mode, and the check and the save of the report of an environment check run in one chain for each repository (`RepositoryBootstrap.serial`), so only one of them starts. The agent run has no reconnect: after a restart of the factory the run ends with `error`, and the orphan cleanup removes the container.

### Environment check

The environment check tests the environment of a repository with no agent and no task. An admin starts it on the "Repositories" page: `POST /api/repositories/:owner/:name/environment-check` with `{ "branch": "default" | "bootstrap" }`. `GET` on the same path gives the last report.

- The environment check commands (`commands/environment-check-commands.ts`) write the report with the state `running` in `environment_checks` (one row for each repository) and start the workflow `environmentCheckWorkflow` with the ID `environment-check/<owner>/<name>`. A second start while a run is running gives `409`. The workflow has no relation to the task workflow.
- The activity `runEnvironmentCheck` (`temporal/environment-check.ts`) reads `.ai-factory/pipeline.yaml` from the branch, takes a runner slot with the labels of the repository, starts the workspace of the environment template (with the build of its image, if necessary), checks out the commit with `setup.sh`, runs the prepare script, and runs the check script (`runCheckDetailed()` of `temporal/check.ts`). It writes no run log file and no `runs` row. It keeps the output in memory for the report: a step has a status, an exit code, a time, a detail, and the last 50 lines when it failed.
- Each text of the report goes through the redactor before the database write. When the activity fails or the factory stops it, `failEnvironmentCheck` writes the state `error`.
- A run on the default branch gives the prepare script the project secrets of the `code` step. A run on the bootstrap branch (`ai-factory/bootstrap`) gives no secrets.
- A run on the default branch that reached the check writes one row in `baseline_checks` for the repository and the checked-out SHA: passed or failed, the findings, the log tail, and the times. A later run on the same SHA replaces the row.
- The baseline check of a task reads this table before the first code run. The activity `runBaselineCheck` (`temporal/baseline-check.ts`) takes the base branch and SHA of the task with `baseOf()`. It returns the stored row, or (with `force`, or with no row) it runs `runCheckOnly()` on the base commit with no agent, with the step name `baseline` and the run kind `baseline`. It writes the row, with redacted findings and log tail, only when the check ran. If the check did not run (the prepare script failed, a secret is missing, or the time limit of the step passed), it writes no row and throws a non-retryable failure with the redacted cause. The task workflow calls it with `early` beside the first spec run (patch `early-baseline-check`): with no stored row, the activity waits until a `spec` run of the task has a runner, then runs the check. The workflow calls it again at the start of the first code step, behind a version marker and `baselineCheck`. A failed result puts the task in `failed` with step `baseline`; **Retry** calls the activity with `force`. A check that did not run also puts the task in `failed` with step `baseline`, and **Retry** calls the activity again.
- `listRepositories()` adds the check `environment` ("The environment works") from the last report at read time, so the periodic checks of `RepoChecker` do not remove it.

## Live updates in the dashboard

The dashboard uses two streams of Server-Sent Events (SSE).

```mermaid
flowchart LR
    agent["Agent container<br/>stdout stream-json"]
    act["runAgentStep"]
    red["Redactor"]
    chunks[("PostgreSQL<br/>run_log_chunks")]
    object[("Object store<br/>runs/task/run.jsonl")]
    store["Store"]
    pg[("PostgreSQL<br/>pg_notify")]
    hub["ChangeHub<br/>LISTEN"]
    ev["GET /api/runs/:runId/events"]
    st["GET /api/stream"]
    dash["Dashboard"]

    agent --> act --> red -- "batch: 1 s or 256 KB" --> chunks
    chunks -- "each 300 ms, only new chunks" --> ev
    chunks -- "upload after run.finished, then delete" --> object
    object -- "when the run has no chunks" --> ev
    act --> store --> pg --> hub --> st
    ev -- "run events" --> dash
    st -- "tasks, runners, repositories changed" --> dash
```

- The run stream sends the events of one run. Each event has a sequence number. The dashboard sends `Last-Event-ID` to continue after a lost connection.
- The board stream sends only the type of the change. The dashboard then reads the lists again from the API.
- Each run event has a sequence number, a time, a source (`factory`, `runner`, or `agent`), and a type. The factory replaces the token values with `***` before it writes an event.
- The run stream stops its timer and reads nothing more after the client disconnects.
- If the `LISTEN` connection breaks, the hub reconnects with a wait of 1 s to 30 s. After a reconnect, it sends one message of each type, so the dashboard reads the lists again. A failure of the first connection stops the start of the factory.

The board reads the tasks in two parts:

- `GET /api/tasks/live` gives all tasks that are not finished: the tasks whose own state, or the state of their epic, is not `pr_ready`, `pr_closed`, `merged`, or `cancelled`. It also gives each story that waits for a person under a finished epic, for its card. The dashboard filters these tasks itself.
- `GET /api/tasks/finished` gives one page of the finished top tasks (done before cancelled, the newest first), with all stories of the epics on the page, and the counts of the tabs. A top task is finished or live by its own state.
- A page of the table shows the live rows first, then the finished rows. The dashboard calculates the offset of the finished rows from the count of the live rows on the earlier pages. It asks for a page of finished tasks only for a new query and only after the first live answer.
- The server gives only the tasks of the repositories that the user can view.

A page of the dashboard loads its data one time when it opens. It loads again after a change event or a reconnect of the board stream. `GET /api/stream` sends no message when it opens.

## Data

PostgreSQL contains the database `factory` and the databases of Temporal. The diagram shows the tables of `factory`.

```mermaid
erDiagram
    repositories ||--o{ tasks : has
    repositories ||--o| environment_checks : has
    repositories ||--o{ baseline_checks : has
    repositories ||--o| onboarding_runs : has
    tasks ||--o{ runs : has
    tasks ||--o{ checkpoints : has
    runs ||--o{ run_log_chunks : "log until the upload"
    tasks ||--o{ spec_versions : has
    tasks ||--o{ spec_comments : has
    tasks ||--o{ spec_problems : has
    tasks ||--o{ task_repos : has
    tasks ||--o{ task_state_log : has
    tasks ||--o{ pr_rounds : has
    tasks ||--o{ pr_reviews : has
    tasks ||--o{ pr_review_comments : has
    tasks |o--o{ tasks : "epic has stories"
    runs |o--o{ pr_rounds : "triage run"
    runners ||--o{ runs : executes
    runs {
        uuid id PK
        int task_id FK
        text step
        text role
        text kind "agent, sync, or baseline"
    }
    run_log_chunks {
        uuid run_id PK
        int first_seq PK
        int last_seq
        text events "JSONL"
    }
    spec_translations {
        text block_hash PK
        text lang PK
    }
    api_tokens {
        uuid id PK
        text provider_id
        text sub
    }
    profiles ||--o{ profile_subscriptions : has
    profiles {
        text provider_id PK
        text sub PK
    }
    tasks ||--o| task_notifications : has
    screenshot_uploads {
        text repo PK
        text sha256 PK
        text url
    }
    saved_branches {
        text repo PK
        text branch PK
        text sha
        text bundle_sha256
    }
    tool_locks {
        int id PK
        text tool
        text request
    }
```

`spec_translations`, `api_tokens`, `screenshot_uploads`, `tool_locks`, and `saved_branches` have no foreign key. A saved branch belongs to a repository and a branch name. The translation cache, the upload addresses, and the tool locks are global, and a token belongs to a user (`provider_id`, `sub`), not to a task.

| Table | Content |
|---|---|
| `repositories` | The repositories from `factory.yaml` and the results of their checks. |
| `tasks` | One row for each issue, epic story, and epic: the kind, the state, the branch, the PR, the status label, the label time, and the merge or close of the PR. |
| `runs` | One row for each run: the step, the kind (`agent`, `sync`, or `baseline`), the round, the outcome, the findings, and the cost. |
| `run_log_chunks` | The parts of the log of a run that is not yet in the object store: the first and last `seq`, the last output line, and the events as JSONL text. |
| `checkpoints` | The notes of the agent. |
| `spec_versions` | All versions of the spec. |
| `spec_comments` | The comments of a person on the spec blocks or on the whole spec, and the replies of the agent. A comment on the whole spec has an empty `block_id` and an empty `block_text`. |
| `spec_translations` | The cache of the translated spec blocks, for each block hash and language. |
| `spec_problems` | The problem reports and the decisions of a person. |
| `task_repos` | The other repositories of a task and their PRs. |
| `pr_reviews` | The PR reviews of each PR round, with the PR, the kind and the reason of the triage, and the reply to the review text. |
| `pr_review_comments` | The review threads of each PR round, with the PR, the kind and the reason of the triage, and the posted reply. |
| `pr_rounds` | One row for each PR round: the route, the override of the reviewer, the triage run, the result of the sync before the triage, and `ci_failures`, the text of the failed CI checks that the agent gets (null: none). |
| `task_state_log` | Each change of the task state, with the step and the time. The "Reports" page uses it. |
| `runners` | The runners, their last health check, and the free disk space of their hosts. |
| `saved_branches` | The saved commit of each task branch and the checksum of its bundle. See "Git data flow". |
| `screenshot_uploads` | The GitHub address of each uploaded screenshot, for each repository and file hash. A retry or a later PR uses it again. |
| `api_tokens` | The API tokens: the hash of the value, the owner, the repositories, the roles, and the expiry. See "Login and access". |
| `profiles` | The profile of a user (`provider_id`, `sub`): the name, the email address, and the copy of the roles from the last login. Each login updates the name and the roles. |
| `profile_subscriptions` | The repositories that a user subscribed to. Deleted with the profile. |
| `environment_checks` | The last report of the environment check of each repository. See "Environment check". |
| `baseline_checks` | The result of a check that ran on a base commit, one row for each repository and SHA. See "Environment check". |
| `tool_locks` | The exact version and the checksums of each tool for a version text, with the replaced locks. See "Tools of a run". |
| `onboarding_runs` | The last onboarding run of each repository. See "Onboarding run". |
| `task_notifications` | The last attention reason that the notifier handled for each task (`null`: none). Deleted with the task. |

The `factory-data` volume contains the mirrors in `repos/`, and, with the `file` store, the task branches in `branches/`, the logs of finished runs in `runs/`, and the screenshots in `screenshots/`. The factory deletes the screenshots of a task `screenshots.keepDays` days after its end, or after the end of its epic.

The object store (`storage/`) keeps the task branches (`branches/`), the logs of finished runs (`runs/<task>/<run>.jsonl`), and the screenshots (`screenshots/<task>/<sha256>.<extension>`). It is the `factory-data` volume (`file`, the default), an Azure Blob container, or an S3 bucket. At its start, the factory tests the store: it writes, reads, lists, and deletes a small object.

The log of an active run is in the table `run_log_chunks`. The writer (`events/run-log-writer.ts`) redacts each event and writes a batch after 1 second or 256 KB. It accepts only the next `seq`, so two attempts cannot mix their events. When 4 MB wait in memory, the factory stops reading the process output of the run until less than 2 MB wait. After `run.finished`, a background upload (`events/run-log-archive.ts`) writes the one file `runs/<task>/<run>.jsonl` and deletes the chunks. A failed upload runs again each 5 minutes and at each start. The log routes read the chunks, else the store (the new key, then the old key `<task>/<run>.jsonl`). The log of an onboarding run is a local file in `onboarding/`.

Data of the "Reports" page:

- The store writes `task_state_log` when it sets the state of a task. The workflow code does not write it. A row with the same state and step as the last row is not written, so a repeated activity adds no row.
- `tasks.labeled_at` is the time of the label from the issue events on GitHub, not the time of the poll. The factory reads the issue events one time for each task. With no "labeled" event, it uses the creation time of the task.
- In `pr_ready`, `pr_checks`, and `pr_closed`, the poller reads the lead PR of the task at each poll. The lead PR is in the main repository, or in a `with` repository when the main repository has no changes (`tasks.pr_repo`). The poller stops after the merge, or `prClosedDays` after a close, and sets `pr_merged_at` or `pr_closed_at`.
- "Rework per task" reads three more sources for the tasks that merged in the period. It counts the spec iterations and the returns to the spec from the full `task_state_log` of a task. It counts the fix rounds from the distinct (`pr_round`, `round`) pairs of its `runs` with `role = 'code'` and `round >= 1`, with the runs of the stories added to the epic. A fix round has the cause "failed check" when the code run of the previous round has a blocking finding with `source = 'check'`, or when that run is missing. It counts the PR rounds by kind from the `pr_rounds` rows created in the period: the `route`, and for `reply` the `sync` result (a conflict, or a merge with a failed check). No new table is necessary.

## Recovery after a restart

- Temporal keeps the history of each workflow. After a restart, the workflow continues from the last completed activity.
- Before the worker starts, the factory uploads the saved bundles of the data folder to a cloud store, and saves each task branch of the mirrors that has no record. A store error stops the start. The loss of the data folder loses no saved branch.
- The log of an active run is in PostgreSQL, so the loss of the data folder loses no log. At the first start of this version, the factory moves the local logs of the active runs into the database. At each start, a run that has a final state and no `run.finished` in its log gets this event.
- The agent process runs detached in its container and writes to files in `/work/run/`, so it continues when the factory stops.
- At the start, the factory marks all runs with the state `running` as `detached`. Then it removes the orphan containers on each runner, but not the containers of detached runs.
- Temporal sees the missing heartbeat after 15 seconds. It then starts the activity again. A restart does not use the 3 attempts of a step for infrastructure errors. The new attempt connects again to the detached run, reads the output file from line 1, and continues the run. If the container is missing, it starts a new run.
- After `reconnectSeconds`, the factory removes the containers of the runs that no step took, and marks these runs `interrupted`. This time starts after the upload of the local files to a cloud store. The log of such a run keeps its events and ends with `run.finished`.

The reconnect of a step:

- The new attempt takes the run of the same task and step in the state `detached` or `running`. It needs a ready runner in the pool, the container, and an agent process that started (the output file exists).
- The attempt takes a slot on the same runner. It does not start the container or copy the input again. The run keeps its ID, its log, its start time, and its runner.
- The attempt reads the output file from line 1 into a new parser, so the usage, the model, and the result come back. The run log does not write the lines that it already has, but the cost counts them.
- The Docker runner follows the output file with `tail -F`. After the agent process ends, it reads the file once more from the next line, so no last line is lost.
- A run that connects again has no setup limit.
- The time limit of the step counts from the start of the run, without the time of a build of an image. If the run is already above the limit, the reconnect stops it as `failed`.
- If the container or the agent process is missing, the attempt removes the container, sets the old run to `interrupted`, and starts a new run from the last checkpoint.
- A restart during the check, or between the end of the agent and the save, runs the check again in the same workspace.
- A worker shutdown ends only the docker client of the check. The check continues in the container until the new attempt stops it.
- The new attempt does not collect the commits again after `finish.sh` completed. Thus the files of the interrupted check do not go into a commit.
- The check runs in its own session. Before the new attempt starts the check, it stops all processes of the session of the old check. Two checks do not run at the same time.
- A worker shutdown keeps the workspace, and the run gets the state `detached`. **Stop**, the time limit, the cost limit, an infrastructure error, and the end of the run remove the container. **Stop** and the limits kill it, also during the check. After a reconnect, **Stop** kills the agent process.
- The merge check has no reconnect. A shutdown removes its workspace, and the run is `interrupted`.
- A runner with a container of a `detached` run is not idle for "Runners on demand" until a step takes the run or the factory removes the container.

## Replay test of the workflows

A change of the code in `apps/factory/src/temporal/workflow/` (the entry is `temporal/workflows.ts`) can break a task that already runs. The task workflow has these modules: `task.ts` selects the step, `code-loop.ts`, `publication.ts`, and `pr-rounds.ts` do the steps, and `sync-branch.ts` syncs the task branch. Temporal saves each step of a task in a history. After a deploy, the worker replays the history on the new code. If the new code gives other steps, the task stops with a nondeterminism error.

The replay test finds this before the merge:

- `apps/factory/test/replay/scenarios/` has one file for each scenario. A scenario gives the workflow, the input, the fake activities, and a drive function that sends signals.
- The scenarios:
  - `task-happy-path`: manual spec review with a change request, code, review, and merge.
  - `task-fail-retry`: the code step fails, a retry, a stop during the review, a retry, and merge.
  - `task-spec-problem`: the code step is blocked, `change_spec` and a new spec, blocked again, `continue`, and merge.
  - `task-pr-triage`: two PR review rounds. The first triage routes to code and the second to spec. Then merge.
  - `task-pr-round-sync`: two PR rounds of a PR with the conflict mark. The first sync before the triage has a conflict and the route is code. The second sync is clean, the route is reply, and the factory pushes. Then merge.
  - `task-spec-translation`: the translation of spec v2 fails and the review continues. Then merge.
  - `task-cancel`: a cancel during the code step.
  - `task-early-baseline`: the early baseline check, a stop during the wait of the gate, a retry, and merge.
  - `epic-final-sync`: a task that the split run makes an epic with the stories `a` and `b`. The sync before the final PR has a problem, the epic goes to `epic_blocked`, **Retry sync**, the final PR, and merge.
  - `epic-final-conflict`: the same epic. The final PR has a conflict, **Resolve conflicts** syncs the epic branch, the PR waits in `pr_ready` again, and merge.
- A scenario can set `patches`. The record script fails when the history has no marker of each listed patch.
- `pnpm --filter factory record-histories [name...]` runs the scenarios on a local time-skipping test server. It writes `apps/factory/test/histories/<scenario>.<commit>.json`. `<commit>` is the short Git commit.
- `apps/factory/test/replay.test.ts` replays each file in `test/histories/` on the current workflow code. It needs no Temporal server. A mismatch fails the test and names the file.
- A scenario with `children` (story keys) also writes `<scenario>--<key>.<commit>.json` for the history of each child story workflow. The epic scenario `epic-final-sync` starts as a task that the plan splits, because this is the only way that the factory starts an epic.
- `pnpm --filter factory test` runs the replay test.

When to record:

- After the commit of a workflow change that adds a `patched()`.
- For a new scenario.

The old history files stay. Each file shows that the old branch of a patch still replays. A change of the workflow code must pass the replay test with all files.

## Login and access

The login mode comes from `authProviders` in `factory.yaml`: no provider is the `none` mode (one user with all rights), and one or more providers is the `oidc` mode. See "Login with OIDC providers" in `docs/CONFIGURATION.md` and "Identity" in `docs/DECISIONS.md`.

Login (`oidc` mode):

- `flow: code` is the authorization code flow with PKCE. The factory reads the issuer configuration of each provider one time at the start. A provider that fails stops the start with an error that names it.
- `flow: id-token` is the implicit flow (`response_type=id_token`, `response_mode=fragment`). A static page on the callback route sends the ID token to `POST /api/auth/token/:id` on the same origin. The factory checks the token with the local JWKS file: the signature, `iss`, `aud`, `azp` (when `aud` has more than one value), `exp`, `iat`, `nonce`, and `state`. It makes no HTTP request to the provider, so the roles and the name must be in the ID token.
- The roles come from `rolesClaims` in the ID token and in the userinfo response. A text place is one top-level claim (it can contain dots). A list place is a path through nested objects, for example `[resource_access, ai-factory, roles]`.
- The session is an encrypted cookie with the key `FACTORY_SESSION_KEY`. It needs no session table, and a restart does not log out the users. A session larger than the limit of a cookie (a user with very many roles) fails at the login.

Checks of a request:

- In the `oidc` mode, each `/api/` route except `/api/health` and `/api/auth/*` needs a session or an API token (`401`). A `POST`, `PUT`, `PATCH`, or `DELETE` needs an `Origin` header equal to the origin of `publicUrl` (`403`).
- `GET /api/me` gives the mode, the user, and the rights. The dashboard hides the buttons that the rights do not permit. The server still decides.
- `can()` in `access/access.ts` decides the rights from the roles and from `access.viewers`, `access.approvers`, and `admins`. An approver is also a viewer.
- A task route asks `can()` about the main repository of the task. A task that the user cannot view gives `404`, as a missing task. A viewer on an approver action gets `403`, before the state and body checks. The other repositories of a task add no check.
- The lists, the epic and story details, the reports, and the live log keep only the visible repositories. `?repo=` with a hidden repository gives the same `400` as an unknown repository. Only an admin can recheck the repositories.
- On `401`, the dashboard opens the login: the provider directly when there is one provider, or `/login`. After the logout, it shows `/login?loggedOut=1`. A closed board stream starts a check of `/api/me`.

Audit (`oidc` mode):

- A manual approval of a spec or a plan keeps the provider `id`, the `sub`, and the name of the person in `tasks`. A spec comment keeps the provider `id`, the `sub`, and the name. Only the name goes to the browser, with a flag `mine` for the comments of the request user.
- An automatic approval, an approval after the timeout, and the `none` mode keep no user. The comment author in the `none` mode is `you`.
- The author of a spec comment (the same provider `id` and `sub`) or an approver can delete it. A comment with no identity (a comment of the factory) can be deleted only by an approver.

API tokens (`oidc` mode only):

- A request with `Authorization: Bearer aif_...` is a token request. It can use only `GET` and `HEAD` (`403`). A request with a token and a session cookie gives `400`. `/api/health` and `/api/auth/*` ignore the header.
- `can()` checks the repositories of the token before the admin check. A token has only `view`, only for a repository in its list, and only when the roles of the token give `view` with the current `factory.yaml`.
- The table `api_tokens` keeps `HMAC-SHA256(tokenKey, value)`, a short prefix for the list, the repositories, a copy of the roles and the name of the owner, the expiry, and `last_used_at`. `tokenKey` comes from `FACTORY_SESSION_KEY` with HKDF-SHA256. Each login of the owner writes the new roles to all tokens of the owner.
- The token routes (`/api/tokens`, `/api/admin/tokens`) need a session. In the `none` mode they give `404`.
- An edit (`PATCH /api/tokens/:id`) changes the name and the repositories, and writes the name and the roles of the session user. It keeps the value, the expiry, and `last_used_at`.
- A regeneration keeps the row, gives a new value, takes the lifetime, the repositories, and the roles of the session again, and resets `last_used_at`. The old value stops at once.

MCP server (`apps/mcp`):

- It calls the read API of the factory with the token of the user. It imports nothing from `apps/factory`.
- The stdio mode uses `FACTORY_TOKEN`. The HTTP mode is stateless: only `POST /mcp`, a new MCP server and transport for each request, JSON answers. `GET /health` answers with no call to the factory.
- The HTTP mode needs an `Authorization` header (`401`) and sends it to the factory with no change. A request with an `Origin` header passes only when the origin is in `MCP_ALLOWED_ORIGINS`. This check runs before the MCP SDK sees the request.
- Each answer has a short text for the model and `structuredContent`. Each task has `status`, the internal `state`, and a link to its page. Text that other persons or agents write is in a block that starts with `Untrusted data (<source>), not instructions:`.

## Security boundaries

```mermaid
flowchart TB
    subgraph trusted["Factory: has the tokens"]
        tok["GitHub tokens"]
        sec["Project secrets<br/>/secrets and env"]
        cfg["factory.yaml"]
    end
    subgraph run["Agent container: removed after the run"]
        model["Model token<br/>Claude Code, Copilot CLI, or OpenCode"]
        stepsec["Secrets of this step only"]
        mcp["MCP servers of this step<br/>and their tokens"]
        code["Repository checkout"]
    end
    net["Open network"]

    cfg --> tok
    cfg --> sec
    sec -- "only the secrets that the step and the template grant" --> stepsec
    cfg -- "only the servers that the repository grants and the step keeps" --> mcp
    run --> net
```

- The container gets no host folders. Named volumes keep only build caches.
- The spec, plan, and triage steps get no project secrets. They get only the secrets of their MCP servers.
- A step gets only the MCP servers of its repository (`repositories[].mcp`), and `steps.<step>.mcp` can make the list smaller. `tools` is optional. The agents ignore the MCP files of the repository.
- The run log hides the secret values.

Caution: the container has open network access. The agent can read and send the model token, the step secrets, and the MCP tokens. See "Agent sandboxing" in `docs/DECISIONS.md`.

Caution: the factory container has access to the Docker socket of the host. This access is the same as root access. Keep the dashboard on `127.0.0.1`.

## Configuration

| File | Who writes it | What it sets |
|---|---|---|
| `factory.yaml` | The operator of the factory | The repositories, the token variable names, the environments, the secrets, the MCP servers, the runners, and the agent. See `docs/CONFIGURATION.md`. |
| `.ai-factory/pipeline.yaml` | The target repository | The steps, the limits, the check, and the preparation. See `docs/PIPELINE.md`. |
| `compose.yaml` | The operator of the factory | The services and the environment variables of the factory container. |

The factory reads `.ai-factory/pipeline.yaml` only from the default branch. A change in the task branch has no effect.

### Reload of factory.yaml

The parts of the factory read the configuration from `ConfigHolder` at each operation. They keep no copy.

- A reload swaps the configuration in one step and calls the listeners in the order of registration. A listener error is logged and does not stop the next listeners.
- The poller and the repository checker restart their timers when their interval changes. After a swap, the factory updates the repository rows and checks only the new and the changed repositories.
- One function checks a text with the same steps as the start of the factory. It gives the configuration, or the list of all errors. The key of an error is the path of the value in the file, for example `repositories.2.label`.
- A reload keeps the old values of the restart keys (`RESTART_KEYS` in `config/schema.ts`) and of the settings from the environment. The answer lists the changed restart keys. `GET /api/settings` gives `restartNeeded`: the restart keys of the last applied text. The list stays until the restart.
- The answer lists the variables that the text uses and that are not set. This is a warning, except for the variables that the start also needs.
- When the repository of a task is not in `factory.yaml`, the task goes to `failed` with an error. "Retry" starts it again after the repository is added.

Three actions apply a text: a save (`PUT /api/settings`), "Reload from file" (`POST /api/settings/reload`), and the watch. They run one after the other in one queue.

- The watch reads the file through its path at each `configWatchSeconds`. It compares the SHA-256 of the file with the hash of the last file that it checked. With a new hash, it logs one line, keeps the hash, and applies the text. A read error is logged one time for each new message, and the next interval tries again.
- A save and a manual reload set the hash too, so the watch does not apply a saved text again.
- A save sends `{ text, hash }`. A file with another hash, or no file, gives `409` with the current hash. A text with errors gives `422`.
- The save copies the old file to `history/` in the folder of `factory.yaml` and removes the oldest copies above `settingsHistory`. Then it writes a temporary file in the same folder, calls `fsync`, gives it the owner and the mode of the old file, and renames it over the old file. A failure before the rename removes the temporary file, and the old file and the configuration stay.
- `GET /api/settings/history` lists the copies, newest first. A name of a copy that does not match the name pattern gives `400`, so a path cannot leave the folder.
- In the read-only mode (`FACTORY_CONFIG_READONLY=true`), a save gives `409` with `readOnly: true`, and the history is empty.

The repository edits of the "Repositories" page use the endpoints under `/api/settings/repositories/`: `preview`, `check`, `label`, `export`, `import`, and `installations`. They only prepare a text or read data. The dashboard then saves the text with `PUT /api/settings`.

- For a block list of `repositories`, the edit changes the text of one item and keeps each other byte. For a missing, empty, or flow list, it writes the YAML tree again. A replace drops the comments inside the old item.
- The diff of a preview and of an import is made on the server.
- The check of an unsaved item uses the same check as the background checks and stores nothing.
- The list of App installations uses a short-lived installation token only for this list. The factory does not keep it and does not give it to the caller.
