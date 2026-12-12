# Architecture

This document tells how the parts of AI Factory work together. It shows the parts, the data flows, and the life of a task.

The code is the source of truth. If this document and the code are different, the code is correct. `docs/DECISIONS.md` gives the reasons for the design.

## Terms

| Term | Meaning |
|---|---|
| Task | One GitHub issue with the label `factory`. The factory keeps one task for each issue. |
| Step | One part of the pipeline: `spec`, `code`, `review`, or `qa`. |
| Run | One execution of one step in one container. A step can have many runs, for example after **Retry**. |
| Round | One code run and the checks after it. A blocking finding starts the next round. |
| Runner | A host that starts the containers of the runs. It is local or remote through SSH (Secure Shell). |
| Workspace | The container of one run. |
| Mirror | A bare Git repository of a target repository in the data folder of the factory. |
| Checkpoint | The notes of the agent from the last successful run. The next run gets them. |
| HITL | Human in the loop. A person approves the spec or makes a decision in the dashboard. |

## System context

The factory is one Node.js process. It uses Temporal for the task workflows and PostgreSQL for its data. Only the factory talks to GitHub.

```mermaid
flowchart LR
    person["Person<br/>dashboard user"]
    github["GitHub<br/>issues, branches, PRs"]
    anthropic["Anthropic API"]

    subgraph host["Factory host: Docker Compose"]
        factory["factory<br/>Node.js process"]
        temporal["Temporal server"]
        tui["Temporal UI"]
        pg[("PostgreSQL")]
        data[("factory-data volume<br/>mirrors, run logs")]
    end

    subgraph runner["Runner host: local or ssh://"]
        agent["Agent container<br/>Claude Code or Copilot CLI"]
        cache[("Named volumes<br/>build caches")]
    end

    person -- "HTTP and SSE on 127.0.0.1:8080" --> factory
    factory -- "poll issues, push branch, open PR, labels" --> github
    factory -- "gRPC" --> temporal
    temporal --> pg
    tui --> temporal
    factory --> pg
    factory --> data
    factory -- "docker CLI: run, cp, exec, rm" --> agent
    agent --> cache
    agent -- "model calls" --> anthropic
```

Important rules:

- The agent container gets no GitHub token. It gets the repository as a `git bundle` and returns its commits as a bundle.
- A runner shares no folders with the factory. Files go into the container and out of it as tar streams through `docker cp`. A local runner and a remote runner then work the same.
- All ports of the factory host use `127.0.0.1`.

## Parts of the factory process

`apps/factory/src/main.ts` starts all parts in one process.

```mermaid
flowchart TB
    subgraph proc["factory process"]
        main["main.ts<br/>start and recovery"]
        poller["Poller<br/>poller.ts"]
        http["HTTP server<br/>http/server.ts, http/routes/, Fastify"]
        worker["Temporal worker"]
        wf["taskWorkflow<br/>temporal/workflow/task.ts"]
        act["Activities<br/>temporal/activities.ts<br/>agent-step.ts, task.ts, pull-request.ts"]
        pipe["Pipeline loader<br/>pipeline/load.ts"]
        mmd["Mermaid check<br/>pipeline/mermaid.ts"]
        agents["Agents<br/>ClaudeCodeAgent, SimulatedAgent"]
        pool["RunnerPool<br/>runner slots"]
        runners["Runners<br/>DockerRunner, SimulatedRunner"]
        mirror["GitMirror<br/>git/mirror.ts"]
        gh["Tracker (GitHubTracker, SimulatedTracker)<br/>tracker/, github/tracker.ts<br/>CodeHost (GitHubCodeHost)<br/>github/code-host.ts, github/github.ts"]
        store["Store<br/>db/store.ts"]
        evlog["RunEventLog and Redactor<br/>events/log.ts"]
        secrets["Secrets<br/>secrets.ts"]
    end

    main --> poller
    main --> http
    main --> worker
    worker --> wf
    worker --> act
    wf -- "proxyActivities" --> act
    poller -- "start workflow" --> wf
    http -- "signals and queries" --> wf
    act --> pipe
    act --> mmd
    act --> agents
    act --> pool
    pool --> runners
    agents --> runners
    act --> mirror
    act --> gh
    act --> store
    act --> evlog
    act --> secrets
    poller --> gh
    poller --> store
    http --> store
```

| Part | Job |
|---|---|
| `main.ts` | Reads `factory.yaml`, runs the database migrations, and starts the other parts in order. The files in `startup/` do the steps: `runners.ts` (runners, power providers, VM state, `RunnerPool`), `cleanup.ts` (marks runs in progress as detached, removes orphan containers, and removes the containers that no step took after `reconnectSeconds`), `worker.ts` (Temporal connections and the worker), and `listeners.ts` (config reload listeners and the runner touch timer). |
| `Poller` | Reads the labeled issues each 30 seconds. It creates a task and starts one workflow for each new issue. |
| `RepoChecker` | Checks the repositories at the start and each `checkIntervalSeconds`, and for the "Recheck" button. A call during a running check gets that check. |
| HTTP server | `http/server.ts` sets up Fastify and the login hooks. The routes are in `http/routes/`, one module for each resource. It serves the dashboard and the API. It sends the actions of a person to the workflow as Temporal signals through `TaskCommands` (`commands/task-commands.ts`). |
| `taskWorkflow` | Decides the order of the steps. It has no files, no network, and no clock, because Temporal replays it after a restart. |
| Activities | Do all work with the outside world: GitHub, Git, the runners, the database, and the files. |
| Pipeline loader | Reads `.ai-factory/pipeline.yaml` from the default branch and validates it. See `docs/PIPELINE.md`. |
| `Agent` | Prepares the input files, runs the agent in the workspace, and reads the result files. |
| `Runner` | Starts, uses, and removes workspaces. |
| `RunnerPool` | Gives each run a free slot on a runner. The slot count stays in memory. |
| `GitMirror` | Keeps the mirrors. It fetches, makes bundles, imports bundles, and pushes. |
| `Store` | A facade (`db/store.ts`). It forwards each method to one repository. |
| Repositories | One class for each aggregate in `db/`: `tasks.ts`, `stories.ts`, `runs.ts`, `spec.ts`, `comments.ts`, `prs.ts`, `runners.ts`, `repositories.ts`, `reports.ts`. Each has its SQL and its row mappers. |
| `Changes` | `db/changes.ts`. The only code that calls `pg_notify`. It owns `CHANGES_CHANNEL`. |
| `db/sql.ts` | The `transaction` helper, `firstRow`, and the `bigint` parser. |
| `RunEventLog` | Writes the events of a run to a JSON Lines file. `Redactor` replaces the secret values with `***`. |

The dashboard (`apps/dashboard`) is a Vue application. The factory serves its built files. `packages/shared` contains the types that the factory and the dashboard both use: the task states, the event format, the API types, and the pipeline.

### Domain module

`apps/factory/src/domain/` has the business types and the branch names: `task.ts` (`Task`, `IssueRef`, `FollowedPr`), `pr.ts` (the PR review and triage types), `issue.ts` (`IssueSnapshot`), and `branches.ts` (`branchFor`, `branchOf`, `epicBranchFor`).

- `domain/` imports only `@ai-factory/shared` and other files of `domain/`. It has no index file: each user imports the file that it needs.
- Code outside `db/` imports `db/store` for `Store`. It imports `STOPPED_RUN_ERROR` and `NewRun` from `db/runs`, `CHANGES_CHANNEL` from `db/changes`, `StoredComment` from `db/comments`, and `FinishedFilter` from `db/tasks`. These are the only names that it takes from the repositories.
- `test/domain-imports.test.ts` checks these rules.

## Life of a task

The workflow owns the task state. The database keeps a copy for the board, and the issue gets a status label. `packages/shared/src/states.ts` gives all states.

```mermaid
stateDiagram-v2
    [*] --> queued: issue gets the label
    queued --> spec_running: pipeline loaded
    spec_running --> spec_running: Mermaid error, one automatic fix
    spec_running --> spec_review: specApproval manual
    spec_running --> coding: specApproval auto
    spec_review --> spec_running: Request changes
    spec_review --> coding: Approve, spec committed
    coding --> coding: check or protected file finding
    coding --> needs_spec_change: agent reports blocked
    needs_spec_change --> spec_running: Change the spec
    needs_spec_change --> coding: Continue with an instruction
    coding --> reviewing: code run succeeded
    reviewing --> coding: blocking finding, round below the limit
    reviewing --> pr_ready: no blocking findings
    reviewing --> pr_ready: round limit, draft PR
    pr_ready --> coding: Request changes, PR round
    pr_ready --> merged: merge
    pr_ready --> pr_closed: close with no merge
    pr_closed --> pr_ready: reopen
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
- The review step and the QA step run at the same time in the state `reviewing`.
- The limits `maxFixRounds` and `maxSpecChanges` come from the pipeline. See `docs/PIPELINE.md`.
- The workflow resolves the saved pipeline with `resolvePipeline()` (`packages/shared/src/pipeline.ts`). The result has all values, also for a task that was saved before a setting existed. The agent step resolves its step with `resolveStep()`, because Temporal can retry an old activity with an old input.

### Actions of a person

The dashboard sends each action to the HTTP API. The API sends a signal to the workflow.

```mermaid
sequenceDiagram
    actor P as Person
    participant D as Dashboard
    participant H as HTTP API
    participant T as Temporal
    participant W as taskWorkflow

    P->>D: Approve spec v2
    D->>H: POST /api/tasks/:id/spec/approve
    H->>T: signal approveSpec with version 2
    T->>W: deliver the signal
    W->>W: accept only in spec_review
    W->>T: start activity commitSpec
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

The workflow refuses an approval of an old spec version.

## One agent run

The activity `runAgentStep` executes one run. The sequence is the same for each step.

```mermaid
sequenceDiagram
    participant W as taskWorkflow
    participant A as runAgentStep
    participant G as GitHub
    participant M as GitMirror
    participant P as RunnerPool
    participant R as Runner
    participant C as Agent container
    participant S as Store

    W->>A: step, round, findings
    A->>G: read the issue text and comments
    A->>S: startRun
    A->>M: fetch, then bundle of base and task branch
    A->>P: acquire a slot, heartbeat while waiting
    A->>R: start workspace with image, env, volumes
    A->>R: copyIn /work/in: prompt, bundle, notes, secrets
    R->>C: setup.sh: checkout /work/repo
    R->>C: prepare script of the project
    R->>C: claude -p --output-format stream-json
    C-->>A: stream events to the run log
    R->>C: finish.sh: commit and make branch.bundle
    A->>R: copyOut /work/out
    A->>R: run the check of the project, code step only
    A->>R: remove workspace
    A->>P: release the slot
    A->>M: import branch.bundle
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
| `/work/repo` | The checkout of the main repository. |
| `/work/out/spec.md` | The spec. Only the spec step writes it. |
| `/work/out/findings.json` | The findings of the review step and the QA step. |
| `/work/out/replies.json` | The replies to the spec comments. |
| `/work/out/problem.md` | The problem report when the code step returns "blocked". |
| `/work/out/branch.bundle` | The new commits of the task branch. |
| `/work/out/notes.md` | The new checkpoint. |

Error handling:

- An agent failure is a result, not an error. The workflow shows `failed` and waits for **Retry**.
- Temporal retries the activity only after an infrastructure error, for example a lost heartbeat.
- The activity sends a heartbeat every 2 seconds until it returns, also while it saves the result. **Stop** gets to the run with the next heartbeat. The time limit of the step covers only the agent and the check.
- The git activities (`openPullRequest`, `startEpic`, `mergeStoryBranch`, `openEpicPr`, `commitSpec`) and the sync activities send a heartbeat the same way (`withHeartbeat`). The workflow runs the git activities with a limit of 15 minutes, so a slow push ends in one attempt, and a lost worker shows after 15 seconds.

## Git data flow

The factory keeps the GitHub token. The container works only with bundles.

```mermaid
flowchart LR
    gh["GitHub repository"]
    subgraph f["factory"]
        mir[("Mirror<br/>data/repos/owner__name.git")]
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
```

- The task branch is `factory/<issue number>`. It exists in the mirror before the first push.
- With `github.write: false`, the branch stays in the mirror. The factory does not change GitHub.
- A change in `.ai-factory/` or `.github/workflows/` is a blocking finding.
- The factory removes `Co-authored-by` lines from the commits of the agent.

## Live updates in the dashboard

The dashboard uses two streams of Server-Sent Events (SSE).

```mermaid
flowchart LR
    agent["Agent container<br/>stdout stream-json"]
    act["runAgentStep"]
    red["Redactor"]
    file[("runs/task/run.jsonl")]
    store["Store"]
    pg[("PostgreSQL<br/>pg_notify")]
    hub["ChangeHub<br/>LISTEN"]
    ev["GET /api/runs/:runId/events"]
    st["GET /api/stream"]
    dash["Dashboard"]

    agent --> act --> red --> file
    file -- "read each 300 ms" --> ev
    act --> store --> pg --> hub --> st
    ev -- "run events" --> dash
    st -- "tasks, runners, repositories changed" --> dash
```

- The run stream sends the events of one run. Each event has a sequence number. The dashboard sends `Last-Event-ID` to continue after a lost connection.
- The board stream sends only the type of the change. The dashboard then reads the lists again from the API.
- If the `LISTEN` connection breaks, the hub reconnects with a wait of 1 s to 30 s. After a reconnect, it sends one message of each type, so the dashboard reads the lists again.

## Data

PostgreSQL contains the database `factory` and the databases of Temporal. The diagram shows the tables of `factory`.

```mermaid
erDiagram
    repositories ||--o{ tasks : has
    tasks ||--o{ runs : has
    tasks ||--o{ checkpoints : has
    tasks ||--o{ spec_versions : has
    tasks ||--o{ spec_comments : has
    tasks ||--o{ spec_problems : has
    tasks ||--o{ task_repos : has
    tasks ||--o{ task_state_log : has
    runners ||--o{ runs : executes
```

| Table | Content |
|---|---|
| `repositories` | The repositories from `factory.yaml` and the results of their checks. |
| `tasks` | One row for each issue: the state, the branch, the PR, the status label, the label time, and the merge or close of the PR. |
| `runs` | One row for each run: the step, the round, the outcome, the findings, the cost, and the path of the log. |
| `checkpoints` | The notes of the agent. |
| `spec_versions` | All versions of the spec. |
| `spec_comments` | The comments of a person on the spec blocks or on the whole spec, and the replies of the agent. A comment on the whole spec has an empty `block_id` and an empty `block_text`. |
| `spec_problems` | The problem reports and the decisions of a person. |
| `task_repos` | The other repositories of a task and their PRs. |
| `task_state_log` | Each change of the task state, with the step and the time. The "Reports" page uses it. |
| `runners` | The runners and their last health check. |

The `factory-data` volume contains the mirrors in `repos/` and the run logs in `runs/`.

## Recovery after a restart

- Temporal keeps the history of each workflow. After a restart, the workflow continues from the last completed activity.
- The agent process runs detached in its container and writes to files in `/work/run/`, so it continues when the factory stops.
- At the start, the factory marks all runs with the state `running` as `detached`. Then it removes the orphan containers on each runner, but not the containers of detached runs.
- Temporal sees the missing heartbeat after 15 seconds. It then starts the activity again. The new attempt connects again to the detached run, reads the output file from line 1, and continues the run. If the container is missing, it starts a new run.
- After `reconnectSeconds`, the factory removes the containers of the runs that no step took, and marks these runs `interrupted`.

## Replay test of the workflows

A change of the code in `apps/factory/src/temporal/workflow/` (the entry is `temporal/workflows.ts`) can break a task that already runs. Temporal saves each step of a task in a history. After a deploy, the worker replays the history on the new code. If the new code gives other steps, the task stops with a nondeterminism error.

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
- A scenario can set `patches`. The record script fails when the history has no marker of each listed patch.
- `pnpm --filter factory record-histories [name...]` runs the scenarios on a local time-skipping test server. It writes `apps/factory/test/histories/<scenario>.<commit>.json`. `<commit>` is the short Git commit.
- `apps/factory/test/replay.test.ts` replays each file in `test/histories/` on the current workflow code. It needs no Temporal server. A mismatch fails the test and names the file.
- A scenario with `children` (story keys) also writes `<scenario>--<key>.<commit>.json` for the history of each child story workflow. The epic scenario `epic-final-sync` starts as a task that the plan splits, because this is the only way that the factory starts an epic.
- `pnpm --filter factory test` runs the replay test.

When to record:

- After the commit of a workflow change that adds a `patched()`.
- For a new scenario.

The old history files stay. Each file shows that the old branch of a patch still replays. A change of the workflow code must pass the replay test with all files.

## Security boundaries

```mermaid
flowchart TB
    subgraph trusted["Factory: has the tokens"]
        tok["GitHub tokens"]
        sec["Project secrets<br/>/secrets and env"]
        cfg["factory.yaml"]
    end
    subgraph run["Agent container: removed after the run"]
        model["Model token<br/>Claude or Copilot"]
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
- The spec step gets no project secrets.
- A step gets only the MCP servers of its repository (`repositories[].mcp`), and `steps.<step>.mcp` can make the list smaller. The spec, plan, and triage steps get only read-only servers with a `tools` list. The agents ignore the MCP files of the repository.
- The run log hides the secret values.

Caution: the container has open network access. The agent can read and send the model token, the step secrets, and the MCP tokens. See "Agent sandboxing" in `docs/DECISIONS.md`.

Caution: the factory container has access to the Docker socket of the host. This access is the same as root access. Keep the dashboard on `127.0.0.1`.

## Configuration

| File | Who writes it | What it sets |
|---|---|---|
| `factory.yaml` | The operator of the factory | The repositories, the token variable names, the environments, the secrets, the MCP servers, the runners, and the agent. See `README.md`. |
| `.ai-factory/pipeline.yaml` | The target repository | The steps, the limits, the check, and the preparation. See `docs/PIPELINE.md`. |
| `compose.yaml` | The operator of the factory | The services and the environment variables of the factory container. |

The factory reads `.ai-factory/pipeline.yaml` only from the default branch. A change in the task branch has no effect.
