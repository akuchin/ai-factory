# AI Factory: decisions and open questions

Date: 2026-11-13. Status: stage 2 in progress.

## Goal

AI Factory is a tool that moves a task from a tracker issue to a pull request (PR).
It starts coding agents on remote machines and updates the task status.

The project starts as a pet project. The author plans to propose it for the main work project later.

## Decisions

### Task source

- The first version reads GitHub Issues.
- Only the label `factory` on the issue starts a task. Only a person with write access to the repository can add a label.
- The agent uses a GitHub token that has access to one repository only.
- The factory polls GitHub in the first version. A webhook needs a public address.
- Jira support comes later.

### Agent

- The agent is Claude Code in headless mode (`claude -p`).
- The first version uses the Claude Code subscription of the author. The command `claude setup-token` gives a token for remote machines.
- The agent and the model provider are configuration, not code. The planned change is to GitHub Copilot or Azure AI Foundry.
- The code has an `Agent` interface. Claude Code is the first implementation.
- Azure AI Foundry changes only the model provider. Claude Code stays the agent.
- GitHub Copilot is a different agent. It needs a second implementation of the `Agent` interface.
- The `Agent` interface defines one event format for logs, cost, and results. The Claude Code implementation converts `--output-format stream-json` to this format. The dashboard reads only this format.
- The credentials are a setting. A change from a subscription token to an API key needs no code change.

Caution: all parallel tasks share the subscription limits.

Confirmed on 2026-11-13 from the Claude Code legal page:

- A person can use a personal subscription with the unmodified Claude Code program for their own work. This applies to the pet project.
- The subscription limits assume ordinary use by one person. Many parallel agents on one subscription can go above this use.
- A tool cannot send the work of other people through the subscription of one person.
- A tool cannot collect or keep the Claude account credentials of its users.
- For a team, the permitted methods are an API key or a cloud provider, for example Microsoft Foundry. The organization that owns the key pays for the use.

Result: the corporate version uses an API key or Microsoft Foundry, not subscriptions. For a final answer about a specific case, ask Anthropic sales.

Confirmed on 2026-11-13: Claude Code supports Microsoft Foundry. The setting `CLAUDE_CODE_USE_FOUNDRY` starts this mode. The login is an API key or Microsoft Entra ID.

### Human in the loop (HITL)

HITL means that a person approves a step before the agent continues.

1. The agent writes the spec. The factory saves it in the database as version 1.
2. The factory adds a comment with a dashboard link to the issue. The comment tells the person that the spec waits for review.
3. The dashboard shows the spec. The person adds comments to the spec in the dashboard.
4. The agent changes the spec after each review. The factory saves each change as a new version.
5. The person approves the spec in the dashboard.
6. The agent writes the code and the tests. A review agent and a QA agent check the result. Then the runner opens a PR. No person takes part in this step. The section "Code step with review and QA" gives the rules.
7. A person approves the PR in GitHub before the merge.

Chat or email notifications come later.

The author selected the dashboard for spec comments. A draft PR in GitHub was the alternative.

The factory database keeps the spec versions and the comments. Each comment points to one spec version.

After the approval, the factory commits the approved spec as a file to the task branch. The PR then contains the spec and the code.

### Spec format and view

- The spec is a Markdown document.
- The spec can contain Mermaid diagrams. Mermaid is a text format for diagrams in Markdown.
- The dashboard renders the Markdown and the Mermaid diagrams.
- GitHub also renders Mermaid in Markdown files. The committed spec shows the same diagrams in the PR.

The spec page has three modes.

- Preview: the rendered document with diagrams. This is the default mode.
- Source: the Markdown text.
- Diff: the changes between two spec versions.

Comment rules:

- The person adds a comment to a block in Preview mode. A block is a heading, a paragraph, a list, a code block, or a diagram.
- The factory saves each comment with the source line range of the block. The agent receives the exact text that the comment refers to.
- A comment on a diagram refers to the full diagram.

The factory checks the Mermaid syntax before it saves a spec version. If a diagram has an error, the agent corrects it. If the dashboard cannot render a diagram, it shows the error and the diagram source.

### Runners

A runner is a machine that executes agent tasks.

- The factory starts one container for each run.
- The code has a `Runner` interface. The first implementation is a Docker runner.
- The Docker runner has a host setting. The value is the local Docker or `ssh://user@host`. Docker uses the same commands for the two values.
- At the start, the factory and all runners use the local machine of the author. A remote VM needs only a new host value.
- A remote VM needs Docker and an SSH account that can use Docker.
- Rule: the factory does not share its own folders with a container. It copies the input to the container and copies the result from the container. This rule keeps the local host and a remote host the same for the code.
- A second implementation comes later for scale. In that implementation, the runner pulls tasks from the queue.

### Scale

- The first version runs 3 parallel tasks.
- The design target is 100 or more parallel tasks.
- At 3 tasks, Docker runners, PostgreSQL, and the subscription token are enough.
- At 100 or more tasks, the factory needs pull runners and a paid model provider. The provider is an API key, Azure AI Foundry, or GitHub Copilot. The subscription limits are too low for this load.

### Factory configuration

The first version reads its settings from a local YAML file and from environment variables. The dashboard has no form for these settings.

- The file `factory.yaml` lists the target repositories.
- Each repository has its own GitHub token. The file contains only the name of an environment variable. The token value stays in the environment.
- The file contains the name and the email of the Git author. The agent uses them for its commits. This setting stays until the corporate version.
- The file contains the public address of the dashboard.
- The dashboard has a "Repositories" page. It shows each repository and the result of four checks: the token is valid, the token has access, the `factory` label exists, and the `.ai-factory/` folder exists.
- A form to add repositories and tokens in the dashboard comes later. It needs safe storage for secrets.

Example:

```yaml
publicUrl: http://localhost:8080
gitAuthor:
  name: Your Name
  email: you@example.com
repositories:
  - repo: akuchin/kknow
    tokenEnv: KKNOW_GITHUB_TOKEN
    label: factory
```

Caution: do not write a token value in `factory.yaml`. A token in a file can go to Git by mistake.

### Project configuration

- Each target repository has an `.ai-factory/` folder.
- The file `.ai-factory/pipeline.yaml` contains the steps, the prompts, the build and test commands, and the HITL points.
- The file `pipeline.yaml` sets a maximum time and a maximum cost for each step. The factory stops a step that goes above a limit.
- A task that a label starts reads `.ai-factory/` only from the default branch. A PR cannot change the commands that run on the runners.
- The folder also defines the container image for the project, for example a JDK or a Rust toolchain.
- Skills and rules use the locations from the section "Skills for more than one agent". Developers use the same files on their machines.
- A shared repository for company templates is possible later.

### Dashboard

The dashboard is necessary for the demo. Development starts with the dashboard. It shows:

- a board of tasks by stage;
- the spec of each task, with comments and an approve button;
- the live log of each agent, in the event format of the `Agent` interface;
- the cost and the time of each task;
- stop and retry buttons;
- the state of each runner.

### User login

- The corporate version uses single sign-on (SSO) through Keycloak. SSO lets a person use one company account for many tools.
- The dashboard connects to Keycloak through OpenID Connect (OIDC), a standard login protocol.
- The first version and the private demo have no login. SSH access to the server protects the private demo.

### Spec comments and GitHub

- The factory does not copy spec comments to GitHub.
- GitHub receives the approved spec, the code, and the task status. The status is a label and a comment on the issue.
- The PR description contains a link to the task page in the dashboard. The reviewer opens the spec history from this link.
- The public address of the dashboard is a factory setting from the first version. The factory builds all links from this setting.

### Technology

- Language: TypeScript for the server and the dashboard.
- Server: Node.js.
- Workflow engine: Temporal with the TypeScript SDK.
- Database: PostgreSQL from the first version. The author changed this decision on 2026-11-13. SQLite was the first plan.
- Dashboard: Vue.
- Target projects use Java, Kotlin, and Rust.

### Repositories

- The first target repository is https://github.com/akuchin/kknow. It has no limit on GitHub Actions.
- The first target repositories are public.
- Corporate repositories come later. They need a decision about secrets and about where the code can go.

## Proposed stages

1. Dashboard and control plane with Temporal: the factory reads issues from GitHub and shows them on the task board. A simulated runner and a simulated agent send test events. The dashboard shows live logs before the real runner exists.
2. End-to-end run: one local Docker runner, agent, live log in the dashboard, PR, status comment and label on the issue.
3. Spec phase with HITL in the dashboard and the pipeline from `.ai-factory/pipeline.yaml`.
4. Many runners, parallel tasks, limits.
5. Later: reaction to review comments and failed continuous integration (CI), Jira, pull runners, corporate secrets.

## Not in the first version

- Reaction to review comments and failed CI. The planned behavior: the factory creates a new task for the fix.
- Jira.
- A second agent, for example GitHub Copilot. The `Agent` interface exists from the first version.

## Open questions

Deferred by the author:

1. Does each task use the token of the person who started it, or one shared token?
2. How does the factory connect a Keycloak account to a GitHub account?
3. How does a developer test a change of `.ai-factory/` before the merge?
4. Where do the secrets of corporate repositories stay, and where can the code go?

## Detailed flows and rules

Each section shows its status.

### Agent state between spec reviews

The problem: a review can take days. The agent must continue later, possibly on a different runner.

Options:

| Option | How it works | Good | Bad |
|---|---|---|---|
| A. Stateless run | Each run starts in a new container. The input is the repository, the last spec version, and the open comments. | Simple. Works on each runner. Works with each agent. | The agent examines the code again in each run. This uses time and tokens. |
| B. Session resume | The factory saves the Claude Code session file after a run. It restores the file in a new container and continues the session. | The agent keeps its full context. | Works only with Claude Code. The session file grows. The file format can change. |
| C. Stopped container | The runner stops the container and keeps it on disk until the review ends. | No change for the agent. | The task stays on one runner. A lost runner loses the state. Bad for 100 or more tasks. |
| D. Stateless run with a checkpoint | Same as option A. In addition, each run returns a checkpoint, and the factory gives it to the next run. | Runners keep no state. Each agent selects what it saves. | The interface has one more part. |

Decision: option D. A checkpoint is a notes file from the agent. The notes list the related files, the findings, and the reasons for the spec decisions. The factory keeps the checkpoint in the database and does not read its content.

Flow of option D:

```mermaid
sequenceDiagram
    participant P as Person
    participant G as GitHub
    participant F as Factory
    participant R as Runner
    P->>G: Add label "factory"
    F->>G: Poll, find the issue
    F->>R: Start container (issue text)
    R-->>F: spec v1, checkpoint v1
    F->>R: Remove container
    F->>G: Comment "spec waits for review"
    Note over P,R: Review. No container runs.
    P->>F: Comments, then "Request changes"
    F->>R: Start container (spec v1, comments, checkpoint v1)
    R-->>F: spec v2, replies, checkpoint v2
    F->>R: Remove container
    P->>F: Approve spec v2
    F->>R: Start container for the code step (spec v2, checkpoint v2)
```

First run:

1. The factory finds an issue with the `factory` label and creates a task.
2. The factory selects a free runner. The runner updates its local copy of the repository and starts a container.
3. The input of the agent is the issue text and the spec step from `pipeline.yaml`.
4. The agent examines the code. It writes two files: the spec and the notes.
5. The factory checks the Mermaid syntax. It saves spec version 1, checkpoint version 1, and the commit that the agent examined.
6. The factory removes the container. The runner is free.
7. The factory adds the comment with the dashboard link to the issue. The task status is "spec waits for review".

Review:

8. The person adds comments in the dashboard. No container runs during the review.
9. The person selects "Request changes". The factory sends all comments to the agent in one run. One comment does not start a run.

Next run:

10. The factory starts a new container on a free runner. This can be a different runner.
11. The input is the issue text, the last spec version, the open comments with their blocks, and the last checkpoint.
12. If the default branch has new commits, the input also contains the old commit. The agent examines only the changes.
13. The agent reads the notes. It changes the spec, writes a reply to each comment, and updates the notes.
14. The factory saves the new spec version, the replies, and the new checkpoint. Then steps 6 to 9 repeat.

Approval:

15. The person approves the spec. The factory starts the code step with the approved spec and the last checkpoint.

Failure:

- If a run fails or goes above a limit, the factory saves nothing from that run. The last spec version and the last checkpoint stay.
- A retry starts from the same input, so a retry is safe.

Later option: the Claude Code implementation adds the session file to the checkpoint. This gives option B with no change in the factory.

Known risk: cache.

- The model provider keeps a prompt cache for minutes, not for days. After a long review, each option pays the full price for the input. The notes keep this input small.
- The dashboard shows the tokens and the cost of each run. If the spec runs cost too much, add the session file to the checkpoint.
- The build cache stays on the runner as a volume. On one local machine, all containers share it.

### Wrong spec during the code step

Status: decision.

The agent finds the problem. The person decides.

```mermaid
stateDiagram-v2
    [*] --> Coding
    Coding --> PrReady: no blocking problem
    Coding --> NeedsSpecChange: blocking problem
    NeedsSpecChange --> SpecReview: person selects "Change the spec"
    SpecReview --> Coding: person approves the new spec
    NeedsSpecChange --> Coding: person selects "Continue" and gives an instruction
    NeedsSpecChange --> Cancelled: person selects "Cancel"
    PrReady --> [*]
    Cancelled --> [*]
```

Flow:

1. During the code step, the agent finds a conflict with the approved spec.
2. The agent applies the rule from the pipeline prompt. The result is "small difference" or "blocking problem".
3. Small difference: the spec does not define a detail, or a detail needs a small change. The agent continues. It adds the difference to a list. The PR shows the list in a "Differences from the spec" section.
4. Blocking problem: a requirement is not possible, or two requirements conflict. The agent stops.
5. Before it stops, the agent pushes its commits to the task branch. The work stays.
6. The agent writes a problem report. The report contains the requirement, the reason, the related code, and a proposed spec change.
7. The factory saves the report and the checkpoint and removes the container. The task status is "needs spec change".
8. The factory adds a comment with a dashboard link to the issue.
9. The person reads the report in the dashboard and selects one action.

Actions of the person:

- Change the spec. The agent writes a new spec version from its proposal. The usual review follows. After the approval, the code step continues on the same branch with the new spec.
- Continue. The person writes an instruction that solves the problem. The code step continues with this instruction. The PR shows the instruction in the "Differences from the spec" section.
- Cancel. The factory stops the task and changes the label on the issue. The branch stays.

Rules:

- The agent does not change an approved spec without a person.
- The person is the one who approved the spec. In the `none` login mode, this is the single user.
- A task can return to "needs spec change" a maximum of 3 times. After that, the factory stops the task and asks for a person. The limit is a setting.
- The pipeline prompt defines the difference between a small difference and a blocking problem. Each project can adjust this rule.

### Test of a configuration change

Status: deferred. The author decides later.

The rule "read `.ai-factory/` only from the default branch" blocks a test before the merge. The proposal has three parts:

1. Validation. A command checks the structure of `pipeline.yaml`. The command runs on the machine of the developer and in CI for each PR that changes `.ai-factory/`.
2. Local run. A command runs the pipeline for one issue on the machine of the developer. It uses the local files, the local Docker, and the token of the developer.
3. Manual run. In the dashboard, a trusted person starts a task and selects a branch for the configuration. The trust comes from the person, not from the PR.

### Skills for more than one agent

Decision:

- The skills stay in `.agents/skills/` as usual files. They use the `SKILL.md` format.
- The rules stay in `AGENTS.md` as a usual file.
- The repository has two symbolic links. `.claude/skills` points to `.agents/skills`. `CLAUDE.md` points to `AGENTS.md`.
- The AI Factory repository uses the same layout.
- Windows is not in scope. All servers and developer machines use Linux or macOS.

Confirmed on 2026-11-13:

- GitHub Copilot reads `SKILL.md` skills from `.github/skills`, `.claude/skills`, and `.agents/skills`.
- Claude Code reads project skills only from `.claude/skills`. It needs the link to `.agents/skills`.
- A change from Claude Code to GitHub Copilot needs no conversion of skills.

### Identity

Decision: the factory does not manage access in the private demo. The login method is a factory setting with two values.

| Value | Use | Who can enter |
|---|---|---|
| `none` | The author alone, and the private demo | Each person who can open the dashboard address. All actions belong to one user. |
| `oidc` | Company, with Keycloak | Each person that Keycloak permits. |

Private demo:

- The factory runs on a server.
- The dashboard listens only on the local address `127.0.0.1` of the server. It is not open to the internet.
- A person opens the dashboard through SSH port forwarding, for example `ssh -L 8080:127.0.0.1:8080 user@server`.
- SSH access to the server controls who can enter. The factory has no user list.
- The dashboard address setting is `http://localhost:8080`. The links in GitHub work for each person who has the SSH connection on the same port.
- The factory polls GitHub, so the server needs no open port for GitHub.

Caution: in the `none` mode, the factory does not know which person approved a spec.

Rejected: login with a GitHub account and an allowlist. It makes the factory manage access.

Proposed for the `oidc` mode: the factory compares the email of the Keycloak account and the GitHub account. GitHub can hide the email. If the email is not available, the person connects the GitHub account one time in the dashboard profile.

## Results of the final review

### Decisions

- Agent logs. The factory writes the events of each run to a file. The database keeps only the task state.
- Default pipeline. The factory contains a default pipeline. A repository with no `.ai-factory/` folder uses the default. The "Repositories" page shows a note, not an error. The demo needs this.
- Task states. One list of task states and status labels exists. The Temporal workflow owns the state. The database keeps a copy for the dashboard.
- Task state API. The factory has an HTTP interface that returns the state of a task. A status badge in GitHub can use it later.
- Failed code step. If the build or the tests fail at the limit, the factory adds a comment to the issue. It also adds the label `factory-failed`. It opens no PR.
- Issue changes during a task. Each run reads the current issue text and comments. The factory saves the text that each run used.
- Subscription token. The author created the token with `claude setup-token`. It is valid for 1 year. The value stays in an environment variable.
- Token test. On 2026-11-13, the author ran Claude Code with this token in a clean `node:22` container. The run returned the correct reply. The container had no other login.

Status badge:

- GitHub loads badge images through its own servers. They need a public address.
- For the demo, the author opens a public address with ngrok. Ngrok is a service that gives a public address to a local port.

Caution: the dashboard has no login in the `none` mode. If ngrok opens the dashboard port, each person with the address can approve a spec.

Decision:

- The factory has a second port that is read-only. It returns only the task state and the badge image.
- Ngrok opens only this second port. The dashboard stays on the local address.

### Secrets and tools in containers

Status: decision.

Requirements from the author:

- Some projects need secret files in the container, for example `.edgerc` for Akamai.
- Some projects need a set of tools and a set of secrets.
- The factory needs templates for these sets.

Design:

- Two types of secrets exist. The GitHub token is necessary only for the push and the PR. Project secrets are necessary for the tools of the agent.
- GitHub token: the agent container gets no GitHub token. The runner pushes the branch and opens the PR after the run.
- Project secrets: `factory.yaml` defines each secret with a name and a source. The source is a local file or an environment variable. Secret values are not in the target repository and not in the database.
- Environment template: `factory.yaml` defines named templates. A template contains the container image with the tools, the secret files with their paths in the container, and the environment variables.
- Grant: `factory.yaml` gives each repository a template. The repository cannot get a secret that the factory owner did not give.
- Least access: each step in `pipeline.yaml` lists the secrets that it needs by name. The spec step gets no secrets.
- The factory copies the secret files to the container at the start. They go away with the container.
- The factory hides secret values in the logs before the dashboard shows them.

Example:

```yaml
secrets:
  akamai-edgerc:
    file: ~/.secrets/project-x/.edgerc
  registry-token:
    env: REGISTRY_TOKEN
environments:
  akamai-tools:
    image: factory/akamai-tools:1
    files:
      - secret: akamai-edgerc
        path: /home/agent/.edgerc
    env:
      REGISTRY_TOKEN: registry-token
repositories:
  - repo: org/project-x
    tokenEnv: PROJECT_X_GITHUB_TOKEN
    environment: akamai-tools
```

### Workflow engine

Decision: the factory uses Temporal from the first version. Temporal is a workflow engine that keeps the state of long processes. The 100-task target needs it, so the factory does not start with its own state code.

What Temporal does:

- One task is one workflow. The workflow stays alive during a review of many days.
- The approval, the "Request changes" action, and the three actions for a wrong spec are signals to the workflow.
- Each agent run is an activity. Temporal applies the retries and the time limits.
- After a restart, each workflow continues from its last step.
- The Temporal page shows the history of each workflow. It helps to find problems.

What stays in the factory:

- The factory database keeps the specs, the comments, the checkpoints, and a copy of the task state for the dashboard.
- Activities write the task state to the database. The dashboard reads the database, not Temporal.
- At the start, the factory removes containers that have no active run.

Infrastructure:

- Local machine and server: Temporal runs in containers with PostgreSQL. Docker Compose starts them. The author changed this decision on 2026-11-13. The first plan was `temporal server start-dev` on the local machine.

Programming model:

- Workflow code only decides the order of the steps. It cannot read files, call the network, or read the clock directly.
- All work with the outside world is in activities.
- The reason: after a restart, Temporal runs the workflow code again from the saved history. The code must give the same decisions each time.
- A change to the workflow code needs care if old workflows still run. Temporal has a version function for this.

### Risk

- Size. The path to the first full demo is stages 1 to 3. Stage 4 is not necessary for the demo.

## Stage 1 decisions

Date: 2026-11-13. Status: decision. The author approved these decisions before the start of stage 1.

### Code step with review and QA

The author added two agents after the code step. QA means quality assurance.

```mermaid
flowchart LR
  spec --> code["code and tests"]
  code --> review
  code --> qa
  review --> gate{"blocking findings?"}
  qa --> gate
  gate -- "yes, round < limit" --> code
  gate -- no --> pr["PR"]
  gate -- "yes, limit" --> draft["draft PR with open findings"]
```

- The code agent writes the code and the tests. It runs the tests.
- The review agent starts in a new container with no context from the code agent. Its input is the issue, the spec, and the diff of the branch. Its output is a list of findings. Each finding has a file, a line, and a severity.
- The QA agent compares the requirements of the spec and the issue with the tests. Its output is a list of cases that have no test. The QA agent does not write code. The code agent adds the missing tests.
- The review agent and the QA agent run at the same time on the same commit.
- Only findings with the severity `blocking` send the task back to the code agent. The factory sends the findings of the two agents in one fix round.
- Other findings go to the "Review notes" section of the PR.
- The setting `maxFixRounds` limits the fix rounds. The default value is 3.
- At the limit, the factory does not stop the task. It opens a draft PR. The PR has an "Open findings" section. A person decides.
- The role and the agent are settings of a pipeline step. For example, the review step can use a different agent.

### Local environment

- Docker Compose starts the long-lived services: PostgreSQL, the Temporal server, the Temporal UI, and the factory.
- One PostgreSQL server keeps three databases: `factory`, `temporal`, and `temporal_visibility`.
- All published ports use the address `127.0.0.1`. The factory listens on `0.0.0.0` inside its container. The port binding keeps the dashboard on the local address of the host.
- The Temporal UI uses the port 8233. The dashboard uses the port 8080.
- The factory does not keep a copy of the token values. Docker Compose passes the token variables from the shell to the factory. The file `compose.yaml` contains only the names of the variables.
- The author sets the tokens with mise in a local file. Git ignores this file.
- The factory starts one container for each agent run. This rule stays. Agents are not long-lived Compose services.
- In stage 1 the simulated agent runs in the factory process. The Docker runner comes in stage 2. In stage 2, the factory uses the Docker socket of the host.

Caution: access to the Docker socket gives root access to the host. Keep the dashboard on the local address.

- The file `factory.yaml` contains the email of the Git author. Git ignores this file. The repository contains `factory.example.yaml`.

### Task states and status labels

The Temporal workflow owns the state. The database keeps a copy for the dashboard.

| State | Label | Meaning |
|---|---|---|
| `queued` | `factory-queued` | The task waits for a runner. |
| `spec_running` | `factory-spec` | The agent writes the spec. |
| `spec_review` | `factory-spec-review` | The spec waits for a person. |
| `coding` | `factory-coding` | The agent writes the code and the tests. |
| `reviewing` | `factory-review` | The review agent and the QA agent check the code. |
| `needs_spec_change` | `factory-needs-spec-change` | The agent found a blocking problem in the spec. |
| `pr_ready` | `factory-pr-ready` | The PR is open. |
| `stopped` | `factory-stopped` | A person stopped the task. |
| `failed` | `factory-failed` | A step failed. |
| `cancelled` | `factory-cancelled` | The task is cancelled. This state is final. |

In stage 1, the factory does not set labels in GitHub. The spec step approves the spec automatically, because the spec review comes in stage 3.

### Stop and retry

- The "Stop" button cancels the current run. The task goes to the state `stopped`. The workflow stays alive.
- The "Retry" button starts the failed or stopped step again from the last checkpoint. It works in the states `stopped` and `failed`.
- The dashboard has no "Cancel" button in stage 1.

### Restart of the factory

- Completed steps do not run again.
- If the factory stops during a run, Temporal starts the step again as a new run. The old run gets the state `interrupted`. Its log file stays.
- A new run uses the last checkpoint. This is the same rule as for a retry.
- The worker sends a heartbeat each second. "Stop" and a lost worker show with the next heartbeat. The default interval of the SDK was 12 seconds.
- Known limit: the factory does not add the cost of an interrupted run to the task. The log file keeps the last usage event of the run.

### Tasks and issues

- The factory creates one task for each issue. It checks the database, not only the workflow ID. The reason: Temporal removes closed workflows after the retention period.
- The poller is a timer in the factory process. It is not a workflow.
- If a person removes the label during a task, the factory does not stop the task in stage 1. The dashboard shows a "label removed" mark. The final behavior is an open question.

### Run events

- Each event is one JSON line in the file `<dataDir>/runs/<taskId>/<runId>.jsonl`.
- Each event has the fields `v`, `seq`, `ts`, `taskId`, `runId`, `source`, and `type`.
- The source is `factory`, `runner`, or `agent`.
- The types are `run.started`, `log`, `message`, `tool.call`, `tool.result`, `usage`, `artifact`, `finding`, and `run.finished`.
- The factory sets `seq` and `ts`. It replaces token values with `***` before it writes an event.
- The dashboard receives the live log through Server-Sent Events (SSE). After a lost connection, the dashboard sends the last `seq`. The server continues from that event.
- The board receives changes through SSE. PostgreSQL `LISTEN` and `NOTIFY` send the changes to the server.

### Agent and Runner interfaces

- `Runner` starts a workspace, copies files in, runs a command, copies files out, and removes the workspace. It has no shared folders.
- `Runner` has a host setting. It also lists orphan workspaces, and the factory removes them at the start.
- `Agent` receives the input files, the last checkpoint, the findings of the last round, and the limits. It returns an outcome, a new checkpoint, output files, findings, and the usage.
- An agent failure is a result, not an exception. Temporal repeats an activity only after an infrastructure error.

### Simulation triggers

The simulated agent reads markers in the issue text. The markers help to test the dashboard.

- `sim:fail`: the code step fails one time.
- `sim:review`: the review agent returns a blocking finding in the first round.
- `sim:qa`: the QA agent returns a blocking finding in the first round.
- `sim:loop`: the review agent always returns a blocking finding. The task goes to a draft PR at the round limit.

## Stage 2 decisions

Date: 2026-11-13. Status: decision. The author approved the plan of stage 2. The code follows these rules.

### Repository transfer

The agent container gets no GitHub token. The factory moves the code with `git bundle`.

```mermaid
sequenceDiagram
    participant G as GitHub
    participant F as Factory (mirror)
    participant C as Agent container
    F->>G: fetch the default branch (token)
    F->>C: copy repo.bundle (default branch, task branch)
    C->>C: agent commits on factory/<issue>
    C-->>F: copy branch.bundle (only the new commits)
    F->>F: import the commits to the mirror
    F->>G: push factory/<issue>, open the PR (token)
```

- The factory keeps a bare Git mirror of each target repository in `<dataDir>/repos/`. The mirror is in the factory data volume. It is not shared with a container.
- The token goes to Git as an HTTP header in an environment variable. It is not in the arguments, the remote address, or a file.
- The task branch is `factory/<issue number>`. It stays in the mirror until the PR step. The next runs of the task get it in the bundle.
- If the agent leaves changes that it did not commit, the factory script commits them with a clear message. The work does not go away.
- The factory owns the task branch. The push uses `--force`.

### Docker runner

- The runner uses the `docker` command. For the host `ssh://user@host`, only `DOCKER_HOST` changes.
- The container starts with `sleep infinity`. Each command of a run is a `docker exec`.
- Files go in and out as tar streams through `docker cp`. The folder `/work/in` has the input, `/work/repo` has the repository, and `/work/out` has the result.
- Each container has the label `ai-factory.run`. At the start, the factory removes each container with this label.
- "Stop" and the limits stop the container with `docker kill`. Killing the docker client does not stop the process in the container.
- The factory container uses the Docker socket of the host. The factory image contains `git` and the `docker` command.

### Agent images

- `factory/agent-base:1` contains Node.js, Git, and Claude Code with a fixed version. The user `agent` (uid 1000) runs the agent, because Claude Code refuses to skip the permission checks for root.
- Project images start from the base image. `factory/agent-rust-tauri:1` adds Rust, pnpm, and the Tauri libraries for `akuchin/kknow`.
- The command `pnpm images` builds the images. A remote runner host needs the same images.

### Environment templates

- The section `environments` in `factory.yaml` defines the image and the named volumes of each template. A repository selects a template with `environment`.
- The volumes keep the build caches on the runner host, for example the Cargo registry, the Cargo target folder, and the pnpm store. They are not factory folders, so the copy rule stays.
- All containers of a template share its volumes. Cargo locks its target folder, so two parallel builds wait for each other.
- The secrets of the templates come later. The design is in the section "Secrets and tools in containers".

### Claude Code agent

- The command is `claude -p --output-format stream-json --verbose --dangerously-skip-permissions --max-budget-usd <step limit>`. The prompt goes through stdin.
- The setting `claude.credentialEnv` lists the names of the credential variables. Only the `claude` command gets the values, not the container start.
- The default prompts of the four roles are in the factory code. Stage 3 reads the prompts from `.ai-factory/pipeline.yaml`.
- The agent writes its result to `/work/out`: `result.json` (outcome and summary), `notes.md` (the checkpoint), `spec.md`, `findings.json`, and `problem.md`.
- The review agent and the QA agent return no checkpoint. Only the spec step and the code step change the notes.
- Claude Code gives the exact cost only at the end of a run. During the run, the factory estimates the cost from the tokens and the model price. The price table is in `apps/factory/src/agent/prices.ts`. The exact cost replaces the estimate at the end.
- The estimate is usually too low: Claude Code reports the output tokens of a message before the message ends. Claude Code applies the cost limit itself with `--max-budget-usd`. The factory also stops a run when the estimate goes above the limit.

### Spec in stage 2

- The factory saves each spec in the table `spec_versions`. The code, review, and QA steps get the last version as `/work/in/spec.md`.
- The factory approves the spec automatically, as in stage 1.
- The PR description contains the spec in a collapsed block. The spec file goes to the task branch in stage 3, after the approval in the dashboard.

### GitHub writes

- The setting `github.write` turns the writes on. The default is `false`: the factory only reads GitHub.
- The GitHub client sends only the write requests in a fixed list: labels, issue comments, and the create and update of a PR. It refuses all other write requests.
- The issue has one status label at a time. The factory removes its other status labels. The label `factory` stays.
- The factory adds a comment to the issue when a step fails and when it opens a PR. Each comment has the link to the task page.
- An error of a label or a comment does not stop the task. The factory writes it to its log.
- The PR title is the issue title. The description has `Closes #<issue>`, the task link, the summary, the review notes, the open findings of a draft, the commits, and the spec.
- If the branch has an open PR, the factory updates its description and opens no second PR.

### Other rules

- The workflow ID is `task:<repo>#<issue>`. A closed workflow with the same ID can start again. The database keeps one task for each issue, so no duplicate task starts.
- The first runs use one slot: all runs share the limits of one subscription.
- A "blocked" code run keeps its commits. In stage 2 the task then goes to the state `failed`. The state `needs_spec_change` comes in stage 3.
- `pnpm up` is the pnpm command `update`. Start the factory with `pnpm run up`.

## Alternatives considered

| Option | Result |
|---|---|
| Claude Code GitHub Action or Copilot coding agent | Rejected. No Jira, no own VMs, no complex pipelines. |
| OpenHands | Not selected. It has no VM fleet control and no project steps. |
| Own state table in place of a workflow engine | Rejected. The 100-task target needs a workflow engine. Temporal is selected from the first version. |
| Agent and sandbox from zero | Rejected. Claude Code gives the agent, skills, hooks, and tool connections. |
