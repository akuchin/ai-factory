# AI Factory: alternatives

This file lists the tools and the approaches that the author examined and did not select.
Read it before you propose a tool. If the tool is in this file, the reason is here.

`docs/DECISIONS.md` contains the selected design.

## How to add an entry

- Add one section for each tool or approach.
- Write what it is, where it is the same as AI Factory, and why it was not selected.
- Write the date and the source of the facts. A fact from a search can be out of date.
- If a condition can change the result, write the condition.

## Summary

| Alternative | Type | Result |
|---|---|---|
| Claude Code GitHub Action, Copilot coding agent | Ready issue-to-PR service | Rejected |
| OpenHands | Open-source agent platform | Not selected |
| Hermes Agent | Open-source personal agent | Not selected. Possible as an agent later. |
| LangChain, LangGraph | Agent framework | Not necessary |
| Own state table | Approach, in place of a workflow engine | Rejected |
| Agent and sandbox from zero | Approach | Rejected |
| Full prompt in `pipeline.yaml`, prompt templates | Approach, stage 3 prompts | Rejected |
| Spec in `.ai-factory/`, spec only in the PR or a comment | Approach, stage 3 spec storage | Rejected |
| Comments on a text range, on a line, or on the full version | Approach, stage 3 spec comments | Not selected |
| Check by the agent only, separate check container, GitHub CI | Approach, stage 3 check | Not selected |
| A list of named checks | Approach, stage 3 check | Not selected. Possible later. |
| Mermaid check only after the run, or only in the dashboard | Approach, stage 3 Mermaid check | Not selected |
| Manual spec approval with no setting | Approach, stage 3 HITL | Not selected |
| "Cancel" only in `needs_spec_change` | Approach, stage 3 cancel | Not selected |
| `patched()` or a second workflow type for stage 2 tasks | Approach, stage 3 deployment | Not selected |
| mise in the agent image, one image for each Akamai repository, `install.sh` at run time | Approach, Akamai image | Not selected |
| `with` only for reading, one task for each project repository, a branch name for each repository | Approach, tasks in more than one repository | Not selected |
| Preparation in the image, in `factory.yaml`, only in the code step, or by the agent | Approach, preparation of the workspace | Not selected |
| Gate tests with fake activities, a PostgreSQL in WASM, a copy of `.ai-factory/` from the base, a PR mark for rule files | Approach, dogfooding | Not selected |
| MongoDB in Testcontainers or embedded, unit tests only, `mongod` from the `mongo` image, Gradle in the image, `nativeCompile` in the check, GraalVM, Temurin | Approach, Java image | Not selected |
| An API for fine-grained tokens, a classic token, browser automation, a GitHub App | Approach, token of a repository | Not selected. A GitHub App is possible later. |
| The host Docker socket, Test Resources with a local `mongod`, Sysbox, rootless dind, one shared daemon | Approach, Docker in a run | Not selected. Sysbox is possible later. |
| Build on the runner host, `docker save` from the Mac, names with no registry and a pull script, public packages, an install of the agent CLIs at each start, a credential helper, arm64 runners | Approach, agent images in the registry | Not selected |
| A copy of the volume files, one `pg_dump` for each database | Approach, move of the data to another host | Not selected |
| Own migration code, postgres-migrations, dbmate, Flyway, graphile-migrate, Kysely, Drizzle | Tool, database migrations | Not selected |
| Prompts in TypeScript strings, the order of the parts and the conditions in Mustache, `.mustache` files, Handlebars, own template syntax, templates for project text, a file fallback for a remote source | Approach, prompt templates | Not selected |
| `git push --force-with-lease`, or a fetch and a check before the push | Approach, push of the task branch | Not selected |
| A confidence score of the agent, questions in the spec Markdown, a new spec run for each answer, approval of a spec with an incorrect questions file | Approach, spec approval with open questions | Not selected |
| A cloud VM for each build, Hetzner Cloud, Kubernetes with an autoscaler, Nomad, a NAT gateway, `az vm stop`, an ephemeral OS disk, `DefaultAzureCredential` | Approach, runners on demand | Not selected |
| The SDK of each provider, a bearer token in `localStorage`, a join of users by email, rights per user and not per role | Approach, access to repositories | Not selected |
| Defaults in the code, a TypeScript copy of the defaults, a merge of lists by position, `factory.example.yaml`, named pipeline presets, all code constants in `factory.yaml`, a lower value above `pipelineLimits`, `maxMinutes` with no old key | Approach, configuration defaults, layers, and limits | Not selected |
| The configuration in the database with versions, a watch of the file with `fs.watch`, a form with one field for each setting, a reload command with no page | Approach, settings page and reload | Not selected |
| The user `node` in the factory image, an entrypoint that changes the owner of `/data` and then starts as `node` | Approach, user of the factory container | Not selected |
| A check of the listen address, a warning in the log, an Origin check with no login | Approach, dashboard with no login on a server | Not selected |

## Claude Code GitHub Action and Copilot coding agent

Date: 2026-11-13. Source: knowledge of the assistant, not examined in detail.

What it is: a ready service that makes a PR from a GitHub issue. It needs no own infrastructure.

Why rejected:

- No Jira support.
- No own virtual machines (VMs).
- No complex pipelines that a project can adjust.
- No spec review with versions and comments before the code step.

## OpenHands

Date: 2026-11-13. Source: knowledge of the assistant, not examined in detail.

What it is: an open-source agent platform. It has an agent, a Docker runtime, an issue resolver, and a web page.

Why not selected:

- No control of a VM fleet.
- No Jira support.
- No project steps that a repository defines.

## Hermes Agent

Date: 2026-11-14. Source: a web search of the project site and its documentation. The author and the assistant did not run it.

What it is: an open-source personal agent from Nous Research. It runs on a server of the user. The user talks to it through chat programs, for example Telegram, Slack, and Discord. It keeps a memory of the user between sessions and makes its own skills from experience.

Where it is the same as AI Factory:

- It can run commands in Docker as a configured environment.
- It uses skills in the open `SKILL.md` format.
- It isolates the agent from the host.

Where it is different:

| Topic | Hermes Agent | AI Factory |
|---|---|---|
| What it is | An agent | A pipeline around a ready agent |
| Work model | One assistant that lives a long time and talks | Many short stateless runs, one for each step of a task |
| Input | A chat message | An issue with the `factory` label |
| Output | A reply or an action | A PR and a task status |
| Review by a person | In the conversation | A spec with versions, comments on blocks, and an approval |
| Memory | Grows automatically, one memory for all tasks | One checkpoint for each task. Skills stay in the repository and get a review. |
| Orchestration | In the agent | Temporal. It survives a restart and a wait of many days. |

Why not selected:

- Hermes Agent is on the same level as Claude Code in the design. It is an agent, not a factory.
- It has no path from an issue to a spec, a review, and a PR.
- It has no control of a runner fleet.
- A team pipeline needs runs that give the same result, skills that get a review, and a record of who approved what. A memory that changes automatically works against this.

Condition that can change the result: Hermes Agent can become a third implementation of the `Agent` interface, after Claude Code and GitHub Copilot.

## LangChain and LangGraph

Date: 2026-11-14. Source: knowledge of the assistant.

What it is: LangChain is a framework to build an agent from model calls. LangGraph is a framework for a graph of steps with saved state and stops for a person.

Why not necessary:

- The agent loop is Claude Code. LangChain is for a team that builds its own agent.
- The orchestration of steps is Temporal. LangGraph does a similar job, so two state engines would do the same work.
- The primary LangGraph version is for Python. AI Factory uses TypeScript.
- LangGraph orchestrates model calls in one agent. AI Factory orchestrates runs of ready agents on many machines, with a review wait of many days.

Condition that can change the result: the factory starts to call a model directly, for example to classify issues or to summarize logs. A direct model call from a Temporal activity is enough for this. A framework is still not necessary.

## Own state table in place of a workflow engine

Date: 2026-11-13.

What it is: the factory keeps the task state in its own database table. At the start, it compares the table with the containers on the runners.

Why rejected:

- The author must write the retries, the time limits, and the recovery.
- The target of 100 or more parallel tasks needs a workflow engine.
- The author selected Temporal from the first version. See "Workflow engine" in `docs/DECISIONS.md`.

A durable job library on PostgreSQL was the third option. It was not selected for the same reason.

## Agent and sandbox from zero

Date: 2026-11-13.

What it is: the author writes the agent loop and the isolated environment.

Why rejected:

- Claude Code gives the agent, the skills, the hooks, and the tool connections.
- The work of the factory is the task control, the runner fleet, and the status updates. No ready tool gives these parts together.

## Stage 3: prompts in `pipeline.yaml`

Date: 2026-11-13. The selected design is in "Prompts" in `docs/DECISIONS.md`.

Full prompt in `pipeline.yaml`:

- The project writes the full prompt, with the contract of the factory.
- Why rejected: a project can break the contract by mistake. Then each run fails. Each project copies the same text. A change of the contract needs a change in each repository.

Only additions to the factory prompt:

- The project adds text at the end of the factory prompt. It cannot replace the role text.
- Why not selected as the only option: a project cannot change the default rules, for example the rule for a small difference and a blocking problem. The selected design keeps this option as `extraInstructions`.

Prompt template with variables, for example `{{contract}}`:

- Why rejected: it needs a template engine and a validation. A template with no `{{contract}}` has the problem of the full prompt.
- Note of 2026-11-16: the factory now uses Mustache templates for its own prompts. See "Prompt templates" below. A project still writes plain text.

## Stage 3: where the approved spec stays

Date: 2026-11-13. The selected design is the file `specPath` in the task branch.

- `.ai-factory/specs/`. Rejected: the agents must not change `.ai-factory/`, and the factory reads this folder only from the default branch. A PR that changes it looks like a change of the configuration.
- Only the PR description and the dashboard, as in stage 2. Rejected: it does not agree with the decision to put the spec in the branch. The spec goes away with the factory database. A long spec can go above the size limit of a PR description.
- A comment on the PR or the issue. Rejected: a comment is easy to lose and has no versions. It needs more GitHub write requests.

## Stage 3: what a spec comment points to

Date: 2026-11-13. The selected design is one Markdown block.

- A selected text range, as in a document editor. Not selected: the position in the rendered page must map to the Markdown source. This works badly for Mermaid diagrams and tables. A new version needs a fuzzy match of the range. Possible later as an optional `quote` field of a comment.
- A line of the Markdown source, as in a code review. Not selected: the person reads the source, not the rendered spec. The line numbers change in each version.
- One comment for the full version. Not selected: the decisions need comments with their blocks. The agent cannot reply exactly.

## Stage 3: who runs the check

Date: 2026-11-13. The selected design is the check script of the project. The factory runs it in the container of the code run.

- The agent only. Not selected: the factory trusts the report of the agent. The agent can report success with no test run. This is the fallback when `pipeline.yaml` has no `check`.
- A separate check container from a clean checkout. Not selected for now: each check builds the project again. For Rust and Tauri this takes minutes, also with the cache volumes. It uses one more runner slot. Condition that can change the result: stage 4 with many runners.
- GitHub CI on the PR. Not selected: the reaction to CI comes in stage 5. It needs `github.write: true`, and the PR opens before the check.
- A list of named checks in `pipeline.yaml`, for example `build`, `test`, `lint`. Not selected for now: more schema and more code. One script can do the same. A list with one item is the same as the selected design, so it can come later with no break.

## Stage 3: Mermaid check

Date: 2026-11-13. The selected design: the agent checks itself with `mermaid-check`, and the factory checks again after the run.

- Only the factory check after the run. Not selected: each error costs one full spec run. The selected design keeps this check as a guard.
- Only the render error in the dashboard. Rejected: the person reviews a broken version. It does not agree with the decision that the factory checks the Mermaid syntax.

## Stage 3: other approaches

Date: 2026-11-13.

- Manual spec approval with no setting. Not selected: each small task and each simulated test waits for a person. Only the owners of the repository can set `specApproval: auto`, because the factory reads `pipeline.yaml` only from the default branch.
- "Cancel" only in `needs_spec_change`. Not selected: a task in `spec_review` or `failed` cannot end.
- The Temporal function `patched()`, or a second workflow type, for the active tasks of stage 2. Not selected: the code keeps a branch for old workflows. For a pet project, the author finishes the old tasks before the deployment.

## Board layout

Date: 2026-11-13.

The author compared four layouts as mock-ups and selected "Inbox" with a switch to "Table".

- "Inbox" as the default view, with large cards, the lanes of "In progress", and a "Done" table. Not selected on 2026-11-21: too much visual noise. The board now has one table with small "Needs you" cards above it.
- "Needs you" as a list of rows over the table, as the first group of one table, or as one line of chips. Not selected on 2026-11-21: the author selected small cards over the table.

- A kanban with groups of phases and narrow empty columns. Not selected: the tasks that wait for a person are still one column among many.
- A split view: a task list on the left and the selected task on the right. Not selected for the board: the task page already shows the details. It can come back as the task page layout.

## Akamai agent image

Date: 2026-11-13. Source: the `mise.toml` files of the Akamai repositories.

- mise in the agent image. The agent runs `mise install` from the `mise.toml` of the repository. Not selected: each run downloads the tools again or needs one more cache. The run also needs `mise trust` for a file from the task branch. The image has fixed versions, and `pnpm images` builds them one time.
- One image for each Akamai repository. Not selected: the tools of the three repositories are small, and they are the same for most tasks. One image is easier to build and to keep on a runner host.
- The workspace in the image: `install.sh` of the wrapper clones the four repositories during the build, with a token as a BuildKit secret or with SSH. Rejected by the author: the image then contains private code, and the build needs access to GitHub.
- A separate image with `sbx` for the terraform and edgeworkers repositories. Not selected: the author wants one image with the common tools. The wrapper gets the same image, but no secrets.
- `install.sh` in the agent container at the start of each run. Not selected: the container has no GitHub token and no SSH key, each run installs Java and the Akamai CLI again, and the factory takes commits only from `/work/repo`. The changes in the other checkouts are lost.

## Tasks in more than one repository

Date: 2026-11-13.

- `with` only for reading. The agent reads the other checkouts, but changes only the main repository. Rejected by the author: a bug in a tool repository, for example `sbx`, also needs a fix in the same task.
- One task for each project repository, with no `with`. Not selected for the Akamai workspace: the issues are in different places, and a change of a property and an EdgeWorker needs two tasks.
- A different branch name in each `with` repository, for example with the name of the main repository. Not selected now: one branch name is easier to read and to find. The factory refuses a repository in two places instead. If two main repositories need the same `with` repository, this can change.

## Selection of the `with` repositories

Date: 2026-11-28.

- A checkout on demand in the container: all bundles are copied, and a script makes a checkout when the agent asks. Not selected: it does not make the copy to the runner smaller, and `prepare` and the tools expect all checkouts.
- A fetch of a repository in the middle of a run. Not selected: the container has no channel to the factory (a remote runner cannot connect to a factory behind a NAT), and a read token in the container breaks the rule "no token in the container".
- `description` in `.ai-factory/` of the main repository. Not selected: the list `with` is in `factory.yaml`, and the description must be next to it.

## Preparation of the workspace

Date: 2026-11-13.

- The preparation in the image. Not selected: the dependencies come from the lock files of the task branch, and the image does not contain private code.
- The preparation in the environment template of `factory.yaml`. Not selected: the commands belong to the project, and the developers of the project change them with the code. The environment template keeps the image and the secrets.
- The preparation only in the code step. Not selected: review and QA also run the tests.
- The preparation by the agent, with an instruction in the prompt. Not selected: the agent can skip a step or use a different command. This is the problem that the preparation solves.

## Project secrets

Date: 2026-11-14.

- Secret variables for the full container (`docker run --env`). Not selected: the check and the setup scripts also get them. The factory gives the variables only to the prepare script and to the agent.
- Secret files directly to their paths with `docker cp` to `/`. Not selected: the tar stream also changes the owner of the parent folders, for example `/home`. The factory copies the files to `/work/in/secrets/` and moves them with `install`.
- Secret files for the full run, also for the check. Not selected: the check does not need them. The factory removes the files after the agent.
- One list of secrets for all steps of a repository. Not selected: a step that only reads the diff, for example review, does not need the secrets of the tools. Each step lists its secrets.
- A secret manager (Vault, 1Password CLI) as a source. Not selected now: a file and a variable are enough for one factory machine. A new source type can come later.
- The values in `factory.yaml`. Rejected: the file must contain only names.

## Process facts

Date: 2026-11-15.

- Get the facts from the `runs` and `spec_versions` tables, with no new log. Not selected: the tables do not show the time of the approval or the cause of a new spec run. A restart also adds interrupted runs.
- Record the cause in the workflow, as an input of the spec activity. Not selected: the state before the spec run gives the same cause. The workflow code then does not change.
- The time of the first poll as the start of the lead time. Not selected: the factory can be stopped, or the repository can come later. The label time from GitHub is the real start.
- New task states `merged` and `pr_closed`. Not selected: the states also change the status labels and the board. Two time fields are enough for the report.
- A GitHub webhook for the merge. Not selected: the factory has no public address. The poller already reads GitHub.
- The average time. Rejected by the author: a few long tasks change the average too much. The page shows the median and the maximum.
- Count the automatic Mermaid fix as spec rework. Not selected: it is not in the brief, and no person waits for it.

## Dogfooding

Date: 2026-11-15.

- Gate tests with fake activities, as in `workflow.test.ts`. Not selected: a task could then change the parser of `pipeline.yaml` or the protected-file check, and the gates still pass. The gates use the real activities.
- A real `Store` on PostgreSQL in WASM (PGlite). Not selected now: it adds a dependency, and the agent container has no PostgreSQL. A fake of the Store is enough. Possible later if the fake becomes large.
- The gate tests as a `package.json` script or in `apps/factory/vitest.config.ts`. Rejected: the task branch controls these files.
- A copy of `.ai-factory/` from `FACTORY_BASE_SHA` before the gate tests. Not selected: a local run then changes the working tree of the person. `check.sh` compares the folder and fails on a difference.
- A mark on each PR that changes rule files. Rejected: the mark matched almost all merges (alarm fatigue).
- An LLM review of each change of the rules. Not selected now: not necessary for the first version.
- The activity tests on the PostgreSQL helper, not on `activities-env.ts`. Not selected: the code agent container of the factory has no Docker and no PostgreSQL, so these tests would skip in the factory runs. `store-pg.test.ts` tests the store behavior that the fake copies (for example the version count of `saveSpec`).

## Java image

Date: 2026-11-16. The selected design is in "Agent images" (`factory/agent-java25-gradle:1`) in `docs/DECISIONS.md`.

- MongoDB in Testcontainers or in the `docker-compose` Gradle plugin. First not possible: the agent container had no Docker socket. Now selected with "Docker in a run" (2026-11-16).
- A local `mongod` with `MONGODB_URI` in the image. Used first, then replaced: the tests then needed MongoDB on localhost, and CI of the team has no `mongod`.
- Embedded MongoDB (flapdoodle) in the tests. Not selected: it changes the dependencies of the project for the factory only. It also downloads `mongod` in each run when the cache is empty.
- Unit tests only, with no MongoDB. Not selected: the agent then cannot check the repository code.
- `mongod` from the image `mongo:8.0`. Not selected: that image is on Ubuntu 24.04. Its `mongod` can need a newer glibc than Debian 12 has.
- Gradle in the image. Not selected: the Gradle wrapper of the project sets the version.
- `nativeCompile` in the check. Rejected by the author: CI makes the native image.
- GraalVM in place of Azul Zulu. Rejected by the author: the factory makes no native image, so `native-image` is not necessary.
- Eclipse Temurin. Rejected by the author: the project team uses Azul Zulu.

## Token of a repository

Date: 2026-11-16. The selected design is in "Token of a repository" in `docs/DECISIONS.md`.

- An API or `gh` command that makes a fine-grained token. Not possible: GitHub has no such API.
- A classic token. Not selected: a classic token gets access to all repositories of the account.
- Browser automation of the full form. Not selected: GitHub can ask for the password or 2FA again (sudo mode), and the form changes. A person must still confirm.
- A GitHub App with an installation token for each repository. Not selected now: it needs an app in each organization and an approval of an organization owner. Possible later, because it removes the manual tokens and the 50 token limit. Note of 2026-11-17: selected as an option for each repository. See "GitHub App access" below.

## Docker in a run

Date: 2026-11-16. The selected design is in "Docker in a run" in `docs/DECISIONS.md`.

- The Docker socket of the host in the workspace. Rejected: the agent then gets root access to the host and to all containers, also the factory, PostgreSQL, and Temporal. One injected line in an issue is enough.
- Micronaut Test Resources with a local `mongod` in the factory and Testcontainers in CI. Not selected by the author: the tests in the factory then are not the same as in CI, and each new service needs a tool in the image.
- The Sysbox runtime for an unprivileged Docker daemon. Not selected now: it must be installed on each runner host, and Docker Desktop on macOS does not support it. Possible later for a Linux runner.
- Rootless `docker:dind-rootless`. Not selected now: it usually also needs `--privileged` or special kernel settings, and Testcontainers has limits with it.
- One shared Docker daemon for all runs. Not selected: the runs then see and can change the containers of other runs.

## Database migrations

Date: 2026-11-16. Source: npm registry and knowledge of the assistant. `node-pg-migrate` 9.0.0 is selected.

- Own migration code with SQL in TypeScript strings. Rejected by the author: no SQL syntax highlight and no check. The code repeats a task that a library does.
- `postgres-migrations`. Not selected: it is not maintained.
- `dbmate`, Flyway. Not selected: a separate program (Go or Java) in the factory image. The factory runs migrations from its Node.js process.
- `graphile-migrate`. Not selected: its main workflow is a "current" migration in development. It is more than the factory needs.
- Kysely or Drizzle migrations. Not selected: they come with a query builder or an ORM. The factory uses `pg` with plain SQL.

## Prompt templates

Date: 2026-11-16. The selected design is in "Prompt templates" in `docs/DECISIONS.md`.

- Prompts in TypeScript strings with string interpolation. Rejected by the author: a person must read the code to read or change a prompt.
- The order of the parts and the conditions in Mustache: a `run` file with partials, sections in sections, and a flag for each input file. Rejected by the author: `run`, `inputs`, and `with` had almost no text, only conditions. Mustache made the logic hard to read. The code now puts the parts in order, and the input texts are data in `inputs.yaml`.
- `.mustache` files with a description comment `{{! ... }}` and no `vars` list. Tried, then rejected by the author: the IDE showed the Mustache syntax, but the variables of a file were not visible at its top. After the logic moved to the code, the templates have few tags, so the syntax colors are less important.
- Handlebars. Not selected: it has helpers with logic in the text. LangSmith does not keep prompts in this format.
- Own template syntax. Not selected: the `mustache` library is small, and its parser gives the variable names for the check.
- One template for each role with all parts in it. Not selected: the four files then repeat the shared parts.
- The per-role rules for more repositories in separate `with/<role>` files. Not selected: each rule is one line. It is one optional line in the contract of the role.
- Templates for `instructions` and `extraInstructions` of a project. Not selected now by the author: a project gets no template engine. Possible later with a short list of permitted variables.
- The files in place of a remote source that is not available. Rejected: the prompt then changes with no sign in the log.
- The contracts in YAML, as lists of rules with a "when" flag. Not selected: the gain is small, and YAML needs quotes for text with ": " or a "{" at the start. The file then does not look like the prompt.
- The contracts in the code, next to the parsers of the output files. Not selected: about half of a contract is behavior text that a person tunes. A test connects the contract with the parsers.
- The contract from a remote source. Rejected: the contract has the safety rules. It must change with the code that checks them.

## Store changes of many rows

- One `insert ... select from unnest(...) on conflict do update` for `syncRepositories` and `syncRunners`. Not selected: the config can contain a name two times, and PostgreSQL then fails with "cannot affect row a second time". The loop in a transaction keeps the result (the last item wins).

## Short spec on the task page

- A cut by the screen height with CSS `max-height`. Not selected: it cuts a diagram in the middle, and the line count of the issue is the Markdown source.

## Push of the task branch

Date: 2026-11-16. Issue: #14.

- `git push --force-with-lease`, or a fetch and a check before the push, so that the push refuses to overwrite the commits of a person. Not selected: the factory then must stop the task or merge the foreign commits. The agent runs on the mirror copy, so this is more code and more states for a rare case. The documented rule is enough for stage 1 to 3.
- Condition that can change the result: many users push to task branches.
- 2026-11-17: the condition came with the PR rounds. A person can push to the branch between two rounds. The check before the push and `--force-with-lease` are selected. See "PR rounds" in `docs/DECISIONS.md`.

## Reaction to the PR review

Date: 2026-11-17. The selected way: a "Request changes" review starts a PR round. See "PR rounds" in `docs/DECISIONS.md`.

- A command `@ai_factory redo` in a comment. Not selected: "Request changes" is the usual way of GitHub, a person does not have to learn it, and it does not mix with normal text. The command is possible as a fallback with no GitHub App.
- A new start of the task after a close of the PR. Not selected: a close usually means "not necessary", and a person then has no way to stop the factory.
- A new task for each fix (the plan before 2026-11-17). Not selected: the PR, the branch, and the history of the task do not continue.
- A start of a closed workflow again when a person reopens the PR after `prClosedDays`. Not selected now: the poller must follow closed tasks, and the workflow needs a second start mode. A person adds the label again for a new task.
- A webhook of the GitHub App. Not selected: the factory polls GitHub, and a webhook needs a public address.
- The REST API for the review threads. Not selected: it has no "resolved" state of a thread. The factory reads the threads with a GraphQL query.

## Tests of the store

- PostgreSQL in WASM (PGlite). Not selected again: this file rejects it for the gate tests. Here `pg.Pool` also needs a socket server, and PGlite has one connection only. The issue asks for a real PostgreSQL.
- Only the PostgreSQL of `compose.yaml`. Not selected: a developer must start the full environment for the tests, and the tests could change the data of the factory. It stays possible with `FACTORY_TEST_DATABASE_URL`.
- A fail, not a skip, when no PostgreSQL is available. Not selected: the agent container has no Docker, so `.ai-factory/check.sh` would fail for each task.
- The gate harness in the normal tests. Not selected: only a person changes `.ai-factory/`, and the gate harness has a different purpose.

## Linter and formatter

- Prettier with ESLint. Not selected: it needs two tools and a set of plugins (`typescript-eslint`, `eslint-plugin-vue`, `eslint-config-prettier`) with settings that must agree. Biome is one dependency with one settings file, and it is fast. ESLint with `eslint-plugin-vue` checks the Vue templates better, but `vue-tsc` already checks the templates of the project.
- Biome formatting of Markdown, YAML, and HTML. Not selected: Biome 2.6.8 changed the prompt files and the documents. The tests of the prompts compare their exact text.
- Condition that can change the result: the Vue rules of Biome become as complete as `eslint-plugin-vue`, or the project needs a rule that only ESLint has.

## Dashboard tests

- Component tests with `@vue/test-utils` and a DOM library (`jsdom` or `happy-dom`). Not selected: more dependencies for small logic in the components. The logic that needs a test moves to `.ts` files, and a source test checks the `.vue` files as text.
- Condition that can change the result: a component gets logic that cannot move to a `.ts` file.

## Spec approval with open questions

Date: 2026-11-17.

- A confidence score that the agent gives to its own spec (for example 0 to 100). Not selected: an agent almost always says that it is sure. The list of open questions is a fact that the person can check, and an empty list is a clear rule.
- Questions as a section of the spec Markdown. Not selected: the factory must read the questions without errors. A JSON file with a schema is simpler to check than a Markdown section.
- A new spec run for each answer. Not selected: the spec follows the recommended options, so the recommended answers need no run. Only other answers start a revision.
- Approval when the questions file is missing or not correct. Not selected: a lost file must not approve a spec. The spec waits for a person.
- `questions` as the default mode. Not selected for now: some repositories (for example the Akamai repositories) need a person for each spec. The project selects the mode in `pipeline.yaml`.

## GitHub App access

Date: 2026-11-17. The selected design is in "GitHub App access" in `docs/DECISIONS.md`.

- One App for all repositories, selected by the owner of the repository. Not selected: the rule is not visible in `factory.yaml`, and one owner cannot use an App for some repositories and a token for others.
- A public App that each account can install. Not selected: anyone could install it, and the factory needs no such reach. A private App for each owner is enough.
- `@octokit/auth-app`. Not selected: it adds several packages for a JWT and one POST request. The factory needs its own lookup of the installation for each repository and its own margin before the end of a token.
- One installation token for all repositories of the installation. Not selected: the token could see the other repositories. A token for one repository keeps the old rule.
- Webhooks of the App. Not selected: a webhook needs a public address. The factory still polls GitHub.
- OAuth tokens of a user through the App. Not selected: the factory acts as itself, not as a person. This is open question 1.


## Triage of the PR review

Date: 2026-11-17. The selected design is in "PR review triage" in `docs/DECISIONS.md`.

- The code agent decides itself if the spec must change. Not selected: a strong code model costs more than a light triage, and a spec change needs the approval rules before the code.
- One kind for the whole review. Not selected: a review usually mixes questions, small fixes, and tests. The kind of each remark gives the replies and the QA cases.
- The `code` and `test` remarks as `findings.json` of the code step. Not selected: `pr-review.json` already has them with the IDs of the threads. Two lists of the same remarks could disagree.
- The route `spec` through `needs_spec_change` and a decision of a person. Not selected: the goal is less waiting for a person. The `specApproval` rules already decide when a person must see the spec.
- A failed triage gives the route `code`. Not selected: the same rule as a missing `findings.json` of the review. A wrong file must be visible, and "Retry" is cheap.
- A label on the PR for the override. Not selected: a line in the review text is in the same action as "Request changes", and the factory needs no new label.
- A new task state `triage`. Not selected: it needs a new label and a board lane for a short step. The step name shows the triage.

## Status labels

Date: 2026-11-17. The selected design is in "Five status labels" in `docs/DECISIONS.md`.

- One label for each task state. Not selected: each fast step change adds two events to the issue timeline, and this is noise. The dashboard and the status comment already show the step.
- The factory removes the old labels, for one release. Not selected: the repository owner removes them by hand, and the code stays clean.

## Epics

Date: 2026-11-17. The selected design is in "Epics" in `docs/DECISIONS.md`.

- Each story PR to the default branch, with a merge by a person. Not selected: a chain of 5 stories needs 5 reviews in a sequence, and each story can break the default branch. The epic branch needs a person only for the plan and the final PR.
- Stacked PRs: a story branch starts from the branch of its dependency before the merge. Not selected: a change in the first PR needs a rebase of all the stack. The automatic merge into the epic branch makes the wait short.
- A GitHub issue for each story, with sub-issues and "blocked by". Not selected: noise in the tracker. The stories are tasks in the database, and the epic page shows them.
- The epic adds the label `factory` to a story issue, and the poller starts the task. Not selected: with no issue for a story, the epic workflow starts the task workflow itself.
- A person approves the spec of each story. Not selected for now: the plan approval and the final PR are enough. The setting can change to `questions`.
- A rebase of the epic branch on the default branch. Not selected: it changes the commits of the merged stories. A merge keeps them.
- New tables for the epics and the stories. Not selected: a story is a task with a base branch. The rows in `tasks` give the runs, the logs, the spec review, and the buttons with no new code.
- A merge commit for a story PR. Not selected: a squash merge gives one commit for each story on the epic branch. A person merges the final PR with a merge commit, so the default branch keeps the stories.
- A poll of the story states from the database in the epic workflow. Not selected: a child workflow gives its result to the parent with no timer and no query.
- A PR for each story (now `epic.storyPr: always`). Not the default: the notifications, the CI runs, and the branches on GitHub for PRs that no person reads.
- The merge API of GitHub for a story with no PR. Not selected: the story branch must then go to GitHub, and the result is a merge commit, not one squash commit.
- The setting "Automatically delete head branches" of the repository. Not selected as the only way: it does not delete a branch with no PR, and the factory cannot check the setting. The factory deletes its branches itself.
- A separate label that starts an epic (`factory-epic`). Used until 2026-11-19. Not kept: the person must know the size of the task before the work starts, and the split run of the step `plan` decides it better.
- An epic for each task. Not selected: one more plan run and one more review for a small task. `epic.autoSplit` lets the plan step decide, with no review for one story.
- An integration step of the factory for a sync conflict. Not selected: a sync story is a usual story with a fixed text, and the code step, the review, and the QA check the merge.

## Agent images in the registry

Date: 2026-11-18. The selected design is in "Agent images in the registry" in `docs/DECISIONS.md`.

- `pnpm images` on the runner host, or `DOCKER_HOST=ssh://user@host pnpm images` from the Mac. Not selected as the main way: a person must remember to build again after each change in `infra/images/`. It stays possible.
- A build on the Mac for `linux/amd64` with `docker buildx`, then `docker save | ssh host docker load`. Rejected: the emulation of amd64 on Apple silicon makes the Rust images very slow, and each copy sends gigabytes.
- The names `factory/<image>:1` in `factory.yaml`, with a script that pulls from the registry and adds these tags on the host. Rejected: the list of images was in three places, a person had to run the script after each new image, and the runner needed `--pull=never` against a strange image from Docker Hub.
- Private packages. Not selected on 2026-11-18: with `ssh://`, the docker client in the factory container pulls the image, so the factory then needs a token with `read:packages` and a `docker login`. Selected on 2026-11-25, because the repository becomes public and the images contain Claude Code and Copilot CLI.
- Public packages. Not selected since 2026-11-25: the licenses of Claude Code and Copilot CLI give no permission to share copies of them.
- An install of Claude Code and Copilot CLI at the start of each run, so the image contains no copy. Not selected: each run downloads them, the start is slower, and the version can change between runs.
- A credential helper (`osxkeychain`, `desktop`) for the registry login of the factory. Not selected: the factory container cannot use the keychain of the host. The login is a `config.json` file with the permissions 600.
- GitHub-hosted arm64 runners in place of QEMU. Not selected now: for a private repository they cost money. Possible later if QEMU becomes too slow.
- Build of each image on each push. Rejected: the Rust images take a long time, and most pushes do not change `infra/images/`.

## Move of the data to another host

Date: 2026-11-18. The selected design is in "Move of the data to another host" in `docs/DECISIONS.md`.

- A copy of the volume `postgres-data` as files (`tar` of `/var/lib/postgresql/data`). Rejected: PostgreSQL does not guarantee that the data files work on a different CPU architecture, and the move is from arm64 to x86_64.
- One `pg_dump` for each database. Not selected: three commands in place of one, and `pg_dumpall` also keeps the roles. The databases are small.

## Runners on demand

Date: 2026-11-18.

- Hetzner Cloud. Not selected: a powered-off server costs the full price. Only a deleted server stops the cost, and the disks are then lost.
- A new VM for each build. Not selected: the images and the build caches are lost, and the start takes longer.
- Only a snapshot, with no data disk. Not selected: the caches are not in a snapshot that is current.
- Kubernetes with an autoscaler, and Nomad. Not selected: a large system for a few runners. The factory already controls the runners.
- A NAT gateway. Not selected: it costs money all day. A public IP on the VM is cheaper.
- `az vm stop` with no deallocate. Not selected: a stopped VM still costs the CPU price. Only deallocate ends it.
- An ephemeral OS disk. Not selected: the disk is lost at each deallocate, with the Docker images.
- `DefaultAzureCredential`. Not selected: it tries other login methods, for example the Azure CLI of the host, so the identity is not clear. The factory uses `ClientSecretCredential`.
- The SSH key in an environment variable. Not selected: it can go to the log and to child processes. The key is a file in a read-only mount.
- A mount of `~/.ssh`. Not selected: it gives the factory all keys of the operator.
- Two file mounts (the key and `known_hosts`). Not selected: Docker makes a missing source as a folder on the host, with the name of the file.
- The setting in `~/.ssh/config` of the container. Not selected: SSH checks its owner and permissions, and a bind mount can have the owner of the host.
- `StrictHostKeyChecking accept-new`. Not selected: it accepts a wrong host at the first connection.
- Spot VMs. Not selected on 2026-11-18: Azure had no Spot capacity for `Standard_D4s_v5` and `Standard_D4as_v5` in `westeurope`, and an eviction stops a task.
- A service principal and a role assignment from Terraform (`azuread`). Not selected on 2026-11-18: in the company tenant, a user can make an application but cannot add a service principal or a password to it (403).
- A service principal from an Entra ID admin. Not selected on 2026-11-18: it is slow, and the secret expires and needs the admin again. The code still accepts `AZURE_CLIENT_SECRET`.
- The private key of the federation from Terraform (`tls_private_key`). Not selected: the key is then in the state. Terraform also cannot make the `n` of the JWKS from a PEM.
- `AzureCliCredential` with the `az` login of the operator. Not selected: the factory image has no `az`, and the token has all rights of the operator.
- Plain `azurerm` resources for the VM, the network interface, the public IP, and the disk. Not selected on 2026-11-18: the Azure Verified Module gives the same resources with less code.
- The Azure Verified Module 0.22.0. Not selected on 2026-11-18: it was two days old and changes the module to `azapi`. 0.21.0 uses `azurerm`.

## Access to repositories

Date: 2026-11-18.

- The SDK of each provider (Keycloak, Auth0). Not selected: each provider needs its own code. OIDC is one standard, and the issuer address is enough.
- A bearer token in `localStorage`. Not selected: a script on the page can read it, and `EventSource` cannot send a header. A session cookie works for both.
- A join of users by email. Not selected: GitHub can hide the email, and an email from another provider can be the same string for another person. A user is the pair (provider `id`, `sub`).
- Rights per user and not per role. Not selected: the operator must change `factory.yaml` for each person. The company already manages roles in the provider.
- `@fastify/session` with a store. Not selected: the memory store loses all sessions at a restart, and a store in PostgreSQL needs a new table and a cleanup of old sessions. An encrypted cookie needs neither.

## Configuration defaults and layers

Date: 2026-11-19. The selected design is in "Configuration defaults and layers" in `docs/DECISIONS.md`.

- Only a `pipeline` section in `factory.yaml`, with the defaults in the code. Not selected: the default values stay in `defaultPipeline()` and in `.default()` of the schema. A person cannot read them in one file.
- The defaults as a TypeScript object in the form of the YAML file, and a test that compares it with `factory.example.yaml`. Not selected: two copies of the same values. The defaults of `factory.yaml` itself stay in `.default()` of the schema.
- A deep merge that also merges lists item by item. Not selected: an item of a list has no stable key, so a merge by position gives a wrong result. Helm also replaces a list. The section `defaults` gives the values of each item.
- `factory.example.yaml` next to `factory.defaults.yaml`. Not selected: two files with the same keys and the same comments. The examples are comments in `factory.defaults.yaml`, and a test validates them.
- Named pipeline presets in `factory.yaml` (`pipelines: { strict: ..., fast: ... }`) that a repository selects. Not selected for now: one layer for each repository gives the same result. A preset can come later with no break.
- All constants of the code in `factory.yaml`, for example the heartbeat and the activity timeouts. Not selected: a wrong value breaks the factory, and nobody changes them for one installation.
- A lower value in place of an error when a pipeline is above `pipelineLimits`. Not selected: the project then gets a run that it did not ask for, with no message.
- Limits only for the cost. Not selected: the time and the rounds also cost money, and a runner slot is busy for the time of the run.
- `maxMinutes` only, with no old key `maxSeconds`. Not selected for now: the tasks of a repository with the old key would fail until a person changes `.ai-factory/pipeline.yaml`.

## Settings page and reload of factory.yaml

Date: 2026-11-19. The selected design is in "Settings page and reload of factory.yaml" in `docs/DECISIONS.md`.

- The configuration in the database with versions. Not selected: a second source of truth next to the file, and the Hetzner server has the file.
- A watch of the file with `fs.watch`. Not selected: an editor writes a file in more than one step, so the factory could load a half file. A bind mount of one file does not send events after a rename.
- A form with one field for each setting. Not selected: many nested lists and maps, and each new setting needs a change of the form.
- Only a reload command (`SIGHUP` or an endpoint) with no page. Not selected: no check before the apply, and the operator does not see the errors.

## Settings page editor

Date: 2026-11-19. The selected design is in "Settings page and reload of factory.yaml" in `docs/DECISIONS.md`.

- Monaco Editor. Not selected: approximately 2 to 5 MB, and it needs web workers and Vite plugins.
- A plain `<textarea>`. Not selected: no highlight and no line numbers.
- A `<textarea>` with a highlight layer (Prism or highlight.js). Not selected: the layer and the text go out of line on long lines and on scroll, and it needs more own code.
- Ace. Not selected: an older API, and it has no ES modules as its base.

## Factory host

Date: 2026-11-19. The selected design is in "Factory host on Hetzner Cloud" in `docs/DECISIONS.md`.

- An Azure VM (`Standard_B2ms`, 2 vCPU, 8 GB) near the runners. Not selected: approximately 10 times the price of a Hetzner server of the same size. The factory runs all the time, so it cannot use the start and deallocate of the runners. A VM in the same network gives SSH to the runners on private addresses and a managed identity, but the federated credential and an allow list of one address are sufficient.
- `ufw` on the server. Not selected: Docker writes its own iptables rules, and `ufw` does not block a published port. The Hetzner Firewall is outside the server.
- Terraform for the server. Not selected: one server that does not change. The cloud config in the Hetzner Console is sufficient.

## Spec translation

Date: 2026-11-19. The selected design is in "Spec translation" in `docs/DECISIONS.md`.

- The translation in the browser (Chrome page translation or the Translator API). Not selected: it does not keep the terms, it breaks code, and it cannot translate a comment to English.
- The spec agent writes `spec.ru.md`. Not selected: each spec run becomes longer and costs more, and the blocks do not always match 1:1.
- A direct call of the Anthropic API from the factory. Not selected: the subscription permits only the unmodified Claude Code program.
- The CLIs in the factory image. Not selected: the image becomes larger, and the code differs from the agent code.
- The translation on a runner. Not selected: an Azure VM can be deallocated, and a start only for a translation is slow.
- The translation of the Mermaid labels. Not selected: a changed label can break the diagram.

## Story specs in the repository

Date: 2026-11-20. The selected design is in "Story specs stay in the factory" in `docs/DECISIONS.md`.

- Commit each story spec always (the old behaviour). Not selected: the files are not read or approved by a person, and they fill the final PR of a large epic.
- Commit the story specs to one folder of the epic. Not selected: they are still files that nobody approved, and the plan already has the content.

## Sync of a task branch with the base branch

Date: 2026-11-20. The selected design is in "Sync with the base branch before each push" in `docs/DECISIONS.md`.

- A rebase of the task branch on the base branch. Not selected: it rewrites the commits of an open PR, the review threads become outdated, and the push needs `--force`. This conflicts with `pushed_sha` and `--force-with-lease`.
- A sync only before the code step. Not selected: the base branch changes during the fix rounds and the review, so the PR can still have a conflict when it opens.
- A code run for each sync. Not selected: an agent run costs money and time, and the factory can do a clean merge itself.


## Route of a conflict review

Date: 2026-11-20. The selected design is in "Route of a conflict review" in `docs/DECISIONS.md`.

- A conflict kind in the triage only. Not selected: the triage cannot know the result of the merge and of the check, and a reply with no push leaves the conflict on GitHub.
- The rule in the default role text of the triage. Not selected: a project can replace the role text, and then the rule would be lost.

## Runner labels

Date: 2026-11-20. The selected design is in "Runners" in `docs/DECISIONS.md`.

- The rule "any label" (a runner needs one label of the repository). Not selected: a repository that needs both Docker-in-Docker and the Akamai tools could run on a runner with only one of them. The rule "all labels" is the safe one.
- Two keys on a repository: the runner names and the labels. Not selected: one key with the name as a label does the same, and the operator learns one rule.
- A failed run when no runner matches. Not selected: a missing runner is often temporary (a new runner, a label that the operator adds), and a failed run needs a manual retry. A waiting run continues after a reload.
- Labels on a pipeline step or on an environment. Not selected: the problem is the tools and the network of the repository, and the repository is the unit that the operator knows. This can come later.

## Story size for an agent

Date: 2026-11-20. The selected design is in "Story size for an agent" in `docs/DECISIONS.md`.

- A setting `epic.maxStories` that fails a plan with more stories. Not selected: a fixed number does not fit epics of different sizes, and a failed plan run costs money. The prompt rule decides the size of each story.

## Task page layout

Date: 2026-11-21.

The author compared layouts as mock-ups and selected the sidebar with the status and the runs, and the log in a drawer.

- Tabs (Plan, Stories, Runs, Log, Pipeline) under a stage bar. Not selected: the person must change tabs to see the runs.
- A timeline of all events with a reply field at the end. Not selected: it is long for a task with many rounds.
- The log in a panel at the bottom of the page, or in the right half of the page next to the plan. Not selected: the drawer keeps the layout of the page.

## Dashboard icons

Date: 2026-11-21.

- SVG markup of the icons written by hand in the code. Rejected: nothing checks that the markup is the same as the original icon, and each new icon needs the markup again.
- `lucide-vue-next`. Rejected: the package is deprecated, and `@lucide/vue` replaces it.
- `@lucide/vue`. Used before Nuxt UI, then removed: the `i-lucide-*` icons of Nuxt UI are the same set, and one icon system is enough.

## Dashboard themes

Date: 2026-11-21.

- The light colors of the Akamai dashboard (Tailwind zinc and blue, the 700 shade) as a fourth theme. Not selected: the GitHub theme has almost the same colors.
- A selection of the primary color at run time (`useAppConfig().ui.colors.primary`), as on the site of Nuxt UI. Not selected for now: the colors of Nuxt UI come from `vite.config.ts` at build time in a Vue application without Nuxt, and Tailwind 4 removes the variables of the colors that the code does not use. It needs a check first.
- The GitHub radii with only `--ui-radius`. Not selected: one value gives 6px for a button or 6px for a card, not both, and a badge is not a pill.
- CSS rules for the GitHub radii on the `data-slot` attributes of Nuxt UI in `style.css`. Not selected: the attributes are internal names of Nuxt UI, and the dashboard has no global CSS for the components.
- The theme in the user settings on the server. Not selected: the theme is a setting of one browser, as the color mode.
- Pastel accents of a light theme mixed with the text color to get 4.5:1 contrast. Rejected: the colors became grey (Latte green became `#486b54`). A mix with black keeps more of the hue.

## Dashboard components

Date: 2026-11-21.

- Hand-made components and CSS. Rejected: the dashboard copied the look of Nuxt UI by hand, and each new element (a modal, a menu, a tooltip) needed new code for the keyboard and the focus.
- Nuxt as the framework of the dashboard. Not selected: the dashboard is a single-page application that the factory serves as static files. Nuxt UI works without Nuxt.
- A move of one page at a time, with the old CSS next to Tailwind. Not selected: the two systems needed work-arounds (no Tailwind preflight, old selectors that skip the Nuxt UI elements), and the dashboard is small enough to move in one change.
- The theme code of the dashboard (`src/theme.ts`, key `theme`). Rejected: `UColorModeButton` and `@vueuse/core` do the same. A person selects the theme again once, because the key changed.

## Reports page

Date: 2026-11-21.

- A table of each merged PR, closed PR, waiting spec, and task with spec rework. Rejected: with tens of PRs in a period the tables hid the numbers, and a list does not show the bottleneck. The Board shows the tasks that wait now.
- A chart library (Chart.js, ECharts, Unovis). Not selected: the page has one line chart and one segmented bar. SVG in a Vue component is less code than a new dependency and its theme settings.
- The median full lead time as a third line of the trend. Not selected: it is almost the sum of the two parts, and three lines are harder to read.
- An average time in each stage. Not selected: the page shows no average (see "Process facts and the Reports page"). The bar shows the share and the sum.
- Buckets by calendar week in the time zone of the browser. Not selected: the server would need the time zone. Buckets from the start of the period need no time zone.

## Board search and pages

Date: 2026-11-21.

- Search and pages in the browser, on the full list from `GET /api/tasks`. Not selected: the list of the finished tasks grows with no limit, and the board loaded all of it again after each change.
- All rows from the server, with one endpoint for the page, one for the "Needs you" cards, and one for the counts. Not selected: the grouping of the stories under the epics and the order of the rows must then be in SQL too, and a live task can move to another page after each change.
- A "Load more" button or a list that loads more rows on scroll. Not selected: a page number goes into the URL, so a link opens the same rows.
- A search filter on the "Needs you" cards. Not selected: the cards are few, and a person must see all of them.
- A full-text index (`pg_trgm`) for the search. Not selected for now: `ilike` on the finished tasks of the visible repositories is fast enough for the current number of tasks.

## JavaScript build of the factory

Date: 2026-11-21 (epic #75).

- A bundle (esbuild) or the output of `tsc`, so the image runs plain `node` with no `tsx`. Not selected: `config.ts`, `prompts/source.ts`, `db/migrations.ts`, and `agent/inputs.ts` find files relative to `import.meta.url` of the source file; `@ai-factory/shared` exports `./src/index.ts`; the Temporal worker bundles `temporal/workflows.ts` from the source at start. A build changes all these paths.
- Node type stripping (`node src/main.ts`). Not selected: the code uses constructor parameter properties, which type stripping does not support.
- Condition: if the paths above get a build step, the image can drop `tsx` and the source.

## Size test of the workflow modules
Date: 2026-11-21 (epic #75).

- The classic TypeScript compiler API (`ts.createSourceFile`) in `workflow-size.test.ts`. Not selected: TypeScript 7 has no such API. A second TypeScript 5 package needs a new dependency.
- Counting braces with a regular expression. Not selected: strings and comments break it. The test uses the unstable API of TypeScript 7 (`typescript/unstable/sync`) instead. Condition: if this API changes, the test needs an update.

## Comment check
Date: 2026-11-21 (epic #75, part 5).

- A regular expression scan for `//` and `/*`. Not selected: a `//` in a string, a template literal, or a regular expression (`/\/\//g`) gives a false comment.
- A second TypeScript 5 package for `ts.createScanner`. Not selected: a new dependency. TypeScript 7 gives the scanner in `typescript/unstable/ast/scanner`. Condition: if this API changes, the test needs an update.
- A review by hand only. Not selected: it does not stop a new comment.

## User of the factory container
Date: 2026-11-23. Source: the `EACCES` error on `mkdir /data/runs/244` on the server after epic #75.

- `USER node` in `Dockerfile` with `group_add` of the Docker socket group. Not selected: the container has the Docker socket of the host, so the process can get root on the host anyway. An old `factory-data` volume of root gave `EACCES`, and the mounted folders needed the owner 1000.
- An entrypoint that starts as root, changes the owner of `/data` to `node`, and starts the factory as `node` with `setpriv`. Not selected: more code for the same small gain.
- Condition: if the factory stops using the Docker socket of the host (for example, only remote runners with SSH), a user that is not root makes the host safer.

## Epic graph in the dashboard
Date: 2026-11-23.

- Keep Mermaid and change its theme, the node shape, and the labels. Not selected: the layout, the fonts, and the dark theme are hard to control, and a node cannot hold a badge, a link, or a cost.
- Vue Flow (`@vue-flow/core`) with the `dagre` layout. Not selected: a large dependency, and the pan, the zoom, and the drag are not necessary for 5 to 30 stories. The scroll of the graph can conflict with the scroll of the page. Condition: if the epics get many more stories, examine it again.
- A layout library (`dagre`, `elkjs`) for the card graph. Not selected: the steps of a dependency graph are the longest path to each story, about 10 lines of code.
- A critical path and the slack of each story on the timeline. Not selected for now: the start of a story depends on the area waits and the story limit too, so the slack from the dependencies only is not correct.
- A linear time axis with no breaks. Not selected: a night of review makes the stories thin lines.

## Dashboard with no login on a server
Date: 2026-11-25. The selected design is in "Access to repositories" in `docs/DECISIONS.md`.

- A check of the listen address (`FACTORY_LISTEN_HOST`). Not selected: in `compose.yaml` the factory listens on `0.0.0.0` in its container, so the check refuses each local start.
- A warning in the log, and the factory starts. Not selected: a person does not read the log, and each visitor stays an admin.
- An Origin and `Host` check also in the `none` mode. Not selected now. Condition: it can protect a local dashboard against requests from other sites in the browser of the operator.

## Login with a provider that the factory host cannot reach
Date: 2026-11-25. Source: issue #115.

- `response_mode=form_post`. Not selected: the provider sends a cross-site `POST`, so the `SameSite=Lax` session cookie is not sent, and the Origin check refuses the `POST`.
- The code flow in the browser with a public client and PKCE. Not selected: the provider needs CORS for the token endpoint, and the dashboard needs more code.
- An SSH tunnel through a laptop. Not selected: it makes a hole in the private network and stops when the laptop sleeps.
- A network path from the server to the VPN. Not selected: it needs the network administrators of the organization.
- A JWKS that the browser sends. Not selected: the server cannot trust a key from the browser.

## ADF conversion for Jira
Date: 2026-11-27. Source: epic #121, story `jira-tracker`. The selected design is in "Jira tracker" in `docs/DECISIONS.md`.

- An ADF library, for example `@atlaskit/editor-markdown-transformer`. Not selected: it brings the Atlassian editor packages for two small conversions.
- `adf-to-md` for ADF to Markdown. Not selected: it is old and made for NodeBB.
- `extended-markdown-adf-parser`. Not selected: it brings remark, unified, and ajv.
- `marklassian` 1.1.0, which has no `<adf>` feature. Not selected: it misses the fixes of 1.2.1 and 1.2.2. Version 1.3.0 with the wrapper is selected.
- The `breaks` option of a shared `marked` instance, for single line breaks. Not selected: it is global state and depends on one copy of `marked`.
- A Jira library (`jira.js`). Not selected: the factory uses 14 requests, and a small client with an injected `fetch` is easier to test with recorded answers.
- Jira transition IDs in the settings. Not selected: the IDs differ between workflows. The name of the target status is what a person knows.


## Jira trigger
Date: 2026-11-27. Source: epic #121, story `jira-wiring`. The selected design is in "Jira as a task source" in `docs/DECISIONS.md`.

- A Jira webhook or an Automation rule with "Send web request". Not selected: it needs a public address for the factory, and a lost request loses a task. The poll is simple and repeats safely.
- A Forge app. Not selected: it needs an app, a deployment, and a way to reach the factory. The factory uses the REST API with one account.
- Only the GitHub for Jira integration, or an Automation rule after the merge. Not selected: it does not start a task, and it does not show the review status.
- A Jira status for each factory status. Not selected: it changes the workflow of the team. The factory uses 3 statuses and 2 labels.
- The "Flagged" field for "needs you". Not selected: a label is simple, and a JQL query or a card color can use it.
- Jira settings in each repository with no named site. Not selected: the same URL and the same credentials would repeat in each repository. Named sites (`jira.sites`) prepare a later router.
- A Jira group in `factory.yaml` (`jira.group`) and a check of the person of the transition and of the comment authors. Used from 2026-11-27 to 2026-11-28, then removed. Reason: the workflow condition and the project permissions in Jira already control it, and the group in `factory.yaml` must be kept the same as Jira by hand. The check also needs one more API call for each person.
- The Jira workflow API for the transition check. Not selected: it needs an administrator account. The check reads the transitions of a real issue.

## GitHub merges API for the epic sync
Date: 2026-11-28. Source: epic #125, story `epic-sync`. The selected design is in "One sync for a task, a story, and an epic" in `docs/DECISIONS.md`.

- The GitHub merges API (`codeHost.mergeBranch()`) to merge the default branch into the epic branch. Not selected: it pushes before any check, so a broken merge goes to the epic branch. It is not atomic for the `with` repositories: one repository can merge and the next can have a conflict. It gives no list of conflict files. The mirror sync has none of these problems.

## Spec commit switch
Date: 2026-11-28. Source: issue #127. The selected design is in "Spec commit switch" in `docs/DECISIONS.md`.

- `specCommit: file | pr | none`, with the spec in a collapsed block of the PR description. Not selected: the PR description has a size limit, and a large plan does not fit.
- `specCommit: all | plans | none` in place of `epic.commitStorySpecs`. Not selected: the schema is strict, and old `factory.yaml` and `pipeline.yaml` files with `commitStorySpecs` would fail.

## Shallow history in the container
Date: 2026-11-29. Source: issue #133. The selected design is in "Shallow history in the container" in `docs/DECISIONS.md`.

- `git fetch --depth 1`. Not selected: `git merge origin/<base>` and `git diff origin/<base>...HEAD` need the common commit of the task branch and the base.
- `git archive` of the last commit. Not selected: it has no Git history, so the agent cannot commit, merge, or return a bundle.
- A partial clone (`--filter=blob:none`). Not selected: the container has no remote, and the agent would need the blobs later.
- A bundle of a shallow clone. Not selected: Git cannot make a bundle from a shallow repository.
- `--shallow-since`. Not selected: a date does not give the common commit of the refs, and the depth is not exact.
- `git clone --bare` of the mirror. Not selected: it keeps only `refs/heads/*`, not the names `refs/remotes/origin/*` that `setup.sh` fetches.
- A mirror cache on each runner. Not selected: it needs a state and a sync on each runner. It is a larger change and is out of scope.

## Repository edits in the dashboard
Date: 2026-11-29. Source: epic #135, story `repo-edit-api`. The selected design is in "Repository edits" in `docs/DECISIONS.md`.

- An `enabled` key on a repository. Not selected: the history of `factory.yaml` is enough, and a second "off" state needs rules for the tasks.
- Secret values in the dashboard (a token field). Not selected: there is no safe storage for secrets, and a new variable needs a restart of Docker Compose.
- A second write endpoint for repositories. Not selected: two paths for the same file need two conflict rules.
- A diff only in the dashboard. Not selected: the preview answer is also for the import rows.
- `doc.toString()` for each edit. Not selected: it writes the flow lists again (`[ a ]` in place of `[a]`), so untouched lines can change. A text edit of the changed items keeps all other bytes.

## JSON Schema in the YAML editor
Date: 2026-11-29. Source: epic #135, story `yaml-json-schema`. The selected design is in "JSON Schema in the YAML editor" in `docs/DECISIONS.md`.

- `codemirror-json-schema` 0.8.1. Not selected: it depends on `shiki`, `markdown-it` 14 (the dashboard has 15), and `json-schema-library`. It adds much code to the editor chunk, and its version is 0.x.
- `monaco-yaml` and `yaml-language-server`. Not selected: Monaco is already rejected for the Settings page editor, and a language server in a web worker is too large for one page.
- A schema file made at build time. Not selected: the dashboard build must then run after a factory step, and the file can differ from the running factory.

## Fonts of the documentation site
Date: 2026-11-30.

- Google Fonts (`fonts.googleapis.com`). Not selected: the browser of each reader sends its IP address to Google. Courts in the EU decided that this needs the consent of the reader.
- Font files copied by hand into `docs/site/public/`. Not selected: an update needs manual work, and each file needs its own `@font-face`. The `@fontsource` packages give the same files with a fixed version.

## CodeQL scan
Date: 2026-12-01. The selected design is in "CodeQL scan" in `docs/DECISIONS.md`.

- The CodeQL default setup of GitHub. Used from 2026-11-30 to 2026-12-01, then replaced. Reason: it has no `paths-ignore`, so each generation of the archify diagrams gives the same false alerts again.
- `paths-ignore` in a file in `.github/codeql/`. Not selected: this folder is not in `PROTECTED_DIRS`, so a task of the factory could hide its code from the scan.
- A fix of the archify pages by hand. Not selected: the next generation removes the fix.

## API tokens
Date: 2026-12-01. The selected design is in "API tokens" in `docs/DECISIONS.md`.

- Encryption of the token value, to show it again later. Not selected: a copy of the database and the key would give each token. A hash gives no usable token, and a user can regenerate a lost token.
- Plain SHA-256 of the value. Not selected: a token has 256 bits of randomness, so a slow hash is not needed, but a keyed hash gives nothing usable to a person who has only the database, and costs nothing.
- A separate secret `FACTORY_TOKEN_KEY`. Not selected: it is one more secret to set and to keep. `FACTORY_SESSION_KEY` is already required in the `oidc` mode, and HKDF gives a different key for the tokens.
- A signed token (JWT) with no table. Not selected: the factory could not revoke one token, could not show the list or the last use, and could not change the roles at a login.
- A slow hash (bcrypt or argon2). Not selected: the value is random with 256 bits, so a guess is not possible, and a slow hash adds a delay to each API request.
- The roles from the provider at each request. Not selected: the factory has no refresh token and no call to the provider between logins, and a tool has no browser for a login. The token keeps the roles of the last login.

## MCP server
Date: 2026-12-01. The selected design is in "MCP server" in `docs/DECISIONS.md`.

- `/mcp` inside the factory. Not selected: the factory would get the MCP SDK and a second access model, and the release of the tool would depend on the factory. A separate program can only do what the token of the user can do, and `npx` needs a small package.
- One tool for each endpoint. Not selected: the descriptions of 15 tools cost many tokens in each conversation, and the model must know the internal API. Three tools with `include` fit about 1500 tokens.
- Code mode (the agent writes code against the API). Not selected: it needs a sandbox for the code, and it makes the tool harder to review and to limit to read access.
- MCP resources and subscriptions. Not selected: many clients use only tools, and a subscription needs a session, which the stateless HTTP mode does not have.
- The deprecated HTTP+SSE transport. Not selected: Streamable HTTP replaces it, and it needs a session.
- GitHub Packages for npm. Not selected: a user needs a token and a registry setting to install the package. npmjs.com works with `npx` and no setup.
- OAuth for remote connectors (claude.ai). Not selected for now: the factory has no OAuth server for tools, and the API tokens give the access. It is a known gap in `SECURITY.md`.
