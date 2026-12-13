# AI Factory: decisions

This file has the design decisions that are true now, with their reasons. The code is the source of truth for the details: if this file and the code are different, the code is correct.

Rules for this file:

- Write only a decision that changes the architecture: the parts of the system, their boundaries, the data flow, who owns a state, the security, or a constraint of an external system (a limit, a race, a Temporal replay rule).
- Do not write a decision about the screens of the dashboard, the style of the code, the tools of the repository, or the text of a prompt. The code, the tests, the user documents, and `CLAUDE.md` have them.
- Write a decision and its reason. Change a decision in its place. Write each decision one time.
- Do not write dates, statuses, stages, issue or PR numbers, history, or approaches that were not selected.
- Do not describe how a part works. Write it in `docs/ARCHITECTURE.md`. Write the settings of a user in `docs/CONFIGURATION.md` and `docs/PIPELINE.md`, and the actions of a user in `README.md`, `docs/USAGE.md`, and `docs/OTHERS.md`.
- Do not copy a default value, a constant, a version, or a file, function, or migration name. The default values are in `apps/factory/factory.defaults.yaml`.
- Hosts and their scripts are in `infra/`, not in this file.

## Product

### Task source

- The factory reads tasks from GitHub Issues or from Jira. See "Jira as a task source".
- On GitHub, only the issue label of the repository starts a task. Reason: only a person with write access to the repository can add a label.
- The factory polls the task source and GitHub. It has no webhook. Reason: a webhook needs a public address.
- The PRs, the reviews, and the branches are always on GitHub.

### Agent

- The agent is a coding agent program in headless mode: Claude Code, Copilot CLI, or OpenCode. The agent and the model provider are configuration, not code.
- All container agents share one file and Git flow of a run. An agent program adds only its command line and the parser of its output.
- Each agent converts its output to one event format for the logs, the cost, and the results. The rest of the factory reads only this format.
- Licence constraint: a personal Claude subscription is only for the work of its owner. A factory for a team uses an API key or a cloud provider, for example Microsoft Foundry.

### Human in the loop

- A person approves the spec before the code step, or the pipeline approves it automatically (`specApproval`).
- No person takes part in the code step. A review agent and a QA agent check the code.
- A person reviews and merges the PR on GitHub. The factory never merges a PR to the default branch.

### Scale

- The number of parallel runs is the sum of the `slots` of the runners.
- The design target is 100 or more parallel tasks. Temporal and the `Runner` interface support it. At this load, the factory needs a paid model provider and pull runners. See "Open questions".

## Tasks and workflow

### Workflow engine

- The factory uses Temporal. One task is one workflow, and the workflow stays alive during a review of many days. Reason: the target of 100 or more parallel tasks and reviews of many days need durable state, and the factory then has no state code of its own.
- Workflow code only decides the order of the steps. All work with the outside world is in activities. Reason: after a restart, Temporal runs the workflow code again from the saved history, and the code must give the same decisions.
- The workflow cannot read the database or the configuration. An activity reads them, and Temporal keeps the result in the history.
- Each activity call that can fail after all retries is guarded: a failure puts the task in `failed`, and "Retry" runs the call again. Reason: a failed workflow gets no "Retry" signal, so the task would stop with no way to continue.

### Task state

- The workflow owns the task state. Activities write a copy to the database. The dashboard and the MCP server read the database, not Temporal.
- A status label on GitHub shows what a person must do, not the step. A change between two states with the same label sends no request to GitHub. Reason: fast steps add no events to the issue timeline.
- The factory creates one task for each issue. It checks the database, not the workflow ID. Reason: Temporal removes closed workflows after the retention period.
- The poller is a timer in the factory process, not a workflow.

### Commands and signals

- One command module has the rules of the task actions. Only this module sends Temporal signals from the HTTP layer.
- The signal handlers of the workflow check the state again. Reason: a signal can arrive after the state changed.
- The workflow checks the stop and cancel flags again after the save of the state and before it starts the agent. Reason: a "Stop" during the save must stop the task before the next agent step.
- "Stop" cancels the current run, and the workflow stays alive. "Cancel" ends the workflow. The branch and the PR stay.

### Restart of the factory

- A run survives a restart of the factory. The agent process runs detached in its container, and the next attempt of the step connects to it again. See "Recovery after a restart" in `docs/ARCHITECTURE.md`.
- The factory runs as one instance. Reason: the start must tell a container that nobody uses from a container that waits for a reconnect.
- The heartbeat of an activity continues until the activity returns, also after the agent ends. Reason: a save of the result longer than the heartbeat timeout makes Temporal run the full agent step again.
- The activities that push, merge, or sync branches also send a heartbeat and have a long time limit. Reason: Temporal starts an activity again when its time limit ends, so a slow push with a short limit can repeat with no end. The activity options are not part of the replay check, so a change of them needs no patch.
- An agent failure is a result, not an exception. Temporal repeats an activity only after an infrastructure error.

### Workflow versions and replay

A workflow that started on old code must replay on new code. Each change of the workflow code keeps this rule, or the deploy waits for an empty factory.

- A change of the workflow code that changes the order of the activities uses a Temporal patch. Do not remove or rename a patch while a workflow that started before it can still run.
- A task keeps its merged pipeline and its start values (`github.write`, the Git author, the branch prefix, the commit pattern) for its full life. Reason: a replay and a retry must give the same result.
- The fallback values for a setting that an old saved pipeline does not have never change.
- Each change of the workflow code must pass the replay test with the recorded histories. See "Replay test of the workflows" in `docs/ARCHITECTURE.md`.
- A change that old workflows cannot replay needs a factory with no running task workflow. Stop the automatic deploy of the host before the merge.

## Spec

### Spec review

- The factory saves each spec version. The code, review, and QA steps get the last version.
- The approval contains the version number. The workflow accepts it only for the version in the review. Reason: a page that was open during a revision can send an old version.
- The factory commits the approved spec to the task branch, not the agent.
- Spec comments stay in the dashboard. GitHub gets only the approved spec, the code, and the status. A comment belongs to one Markdown block of one version and keeps the block text.

### Spec approval with open questions

- In the mode `specApproval: questions`, the spec follows the recommended options. The factory approves it after a timeout when nobody answers, or when the answers are the recommended options.
- Open comments at the timeout stop the automatic approval. Reason: a person works on the review.
- A missing or incorrect questions file is not "no questions". Reason: a lost file must not approve a spec.
- The wait is a Temporal timer, so it continues after a restart.

### Agent state between spec reviews

- Each spec run starts in a new container. Its input is the repository, the last spec version, the open comments, and the last checkpoint: a notes file of the agent that the factory keeps in the database.
- Reason: the runners keep no state, so a task can move to a different runner, and a lost runner loses no state.
- A failed run saves nothing, so a retry is safe.
- Known risk: the prompt cache of the provider keeps for minutes, not days. Each run after a long review pays the full input price.

### Spec translation

- The spec in Git and in the PR stays in English, and the agent gets only English. The dashboard translates the spec for a review in another language, and translates a comment to English before it is saved.
- The cache key is the hash of the English block text, and the cache is global.
- A translation failure never fails the task. The dashboard then shows English.

### Wrong spec during the code step

- The agent does not change an approved spec. It finds the problem, and a person with the `approve` access decides.
- A blocking problem: the agent pushes its commits to the task branch and stops. The work stays. `maxSpecChanges` limits the returns.

## Code step and PR

### Code step with review and QA

- The review agent starts in a new container with no context from the code agent. Its input is the issue, the spec, and the diff.
- The review agent and the QA agent run at the same time on the same commit. Their blocking findings go to the code agent in one fix round.
- At the round limit, a blocking finding of review or QA gives a draft PR. A person decides. A failed check or a finding of the factory gives `failed` and no PR.
- The role and the agent are settings of a pipeline step.

### Check script

- The factory reads the check and the prepare script from the default branch, writes its own copy into the container, and runs this copy. Reason: the agent can change each file in the container.
- The check runs in the same container as the agent. Reason: the build output stays, so the check is fast.
- "Retry" and each new round read these scripts again. A changed script makes the task forget which tips passed the check. Reason: a task that failed on a wrong check gets the fixed script with no new task.

### Protected files

- A change in `.ai-factory/` or `.github/workflows/` in a repository of the task is a blocking finding of the factory. Reason: these folders hold the checks of the work of the agent. The agent must not change its own checks.

### GitHub writes

- `github.write: false` makes the factory read only.
- The GitHub client sends only the write requests in a fixed list and refuses all others. A GraphQL request can only be a query. Reason: a bug or a wrong prompt cannot make other changes on GitHub.
- The factory reads the review threads with GraphQL. Reason: the REST API has no "resolved" state of a thread.
- Each GitHub request has a time limit. Octokit ignores its `timeout` option, so the factory gives it a `fetch` with an abort signal. Reason: a lost connection must not stop the poller for hours.
- An error of a label or a comment does not stop the task. An error of the PR step puts the task in `failed`.

### Commit message pattern

- A repository can set the pattern of its GitHub ruleset. Reason: the ruleset refuses each commit with no task tag, so a push fails or a person cannot merge the PR.
- The factory puts the prefix before its own commits and PR titles. The agent container gets a `commit-msg` hook. The factory checks each new commit after the run and does not push a commit that does not match. It never rewrites the commits of the agent.

### Sync with the base branch

The rules for the user are in "Sync with the base branch" in `docs/PIPELINE.md`.

- Before each push, the factory merges the base branch into the task branch in its mirror. Reason: a PR that the factory opens or updates has no conflict at the time of the push.
- A clean merge needs no agent. The factory runs only the check on the merge commit.
- The factory makes the merge commits of all repositories first, and moves a ref only if no repository has a conflict. Reason: the PRs of the task stay consistent.
- A ref moves with a compare-and-swap on the old tip. Reason: a person can move the branch during the sync.
- A conflict gives a conflict round: the agent merges. Reason: only the agent can resolve a conflict. A conflict round does not use the fix rounds, because a conflict is not a defect of the code.
- The workflow keeps the last tip of each repository on which the check passed. The sync runs the check for any other tip. Reason: a rule about "my merge commit" needs a guess.
- One sync core serves a usual task, a story, and the epic branch.
- The factory accepts the merge commits that "Update branch" on GitHub adds. Other commits of a person stop the task.

### Push of the task branch

- The factory owns the task branch. The mirror is the source of the branch, and the factory does not fetch the branch back from GitHub.
- Before a push, the factory compares the remote branch with its last push. If a person pushed, the task goes to `failed`. The push uses `--force-with-lease`. Reason: the factory must not remove the commits of a person.
- The factory checks all repositories of the task before it pushes one.

### PR rounds

- A "Request changes" review of the PR starts a PR round in the same task, branch, and PR. Reason: a fix after the review keeps the PR and the history of the task.
- PR rounds need a GitHub App. Reason: the author of a PR cannot select "Request changes" on their own PR, so the PR must come from a bot.
- A PR round uses the states `coding` and `reviewing`. Reason: Stop, Retry, and the labels work with no change.
- The poller reads the PRs of each task in `pr_ready` and `pr_closed` and sends a signal. The workflow takes only the events that it waits for. The poller saves a merge or a close only after the signal arrives. Reason: a failed signal comes again on the next poll.
- The task keeps the ID of the last review that it took. Reason: GitHub gives the review IDs from one sequence, so a repeated signal starts no second round.
- The reviews come from all PRs of the task. The merge and the close come only from the lead PR.

### Who can start a PR round

- The factory takes a review and a thread comment only from a trusted author. Reason: the text goes to an agent (prompt injection). See "Who can give a task".
- A review and a review thread comment of a Bot never count, also from an installed GitHub App. Reason: a "Request changes" review makes the factory change the code of an open PR, and only a person gives this command. A bot that reviews code (a linter, a scanner) writes many reviews, and each one would start a round.
- A reply of the factory starts with "AI Factory:", and its author must be a Bot. Reason: each person can start a reply with this text.

### Conflict of a waiting PR

- The poller reads the merge state of the lead PR with no extra API call. An unknown state keeps the last mark. Reason: GitHub calculates the value in the background.
- `prConflict` selects who starts the conflict round. The default is a button. Reason: many teams want to see a conflict before the factory changes the PR.
- A "Request changes" review of a PR with a conflict runs the sync before the triage. Reason: the triage then knows the result of the merge.

### PR review triage

- Before the work of a PR round, a cheap `triage` step gives each remark a kind. The kinds select the route: a new spec, code, or only replies. Reason: a code run for each round wastes runs.
- A remark with no kind or an unknown kind gets `code`. Reason: a wrong file cannot skip the work.
- A line `factory: spec` or `factory: code` in the review sets the route. The factory reads it, not the agent.
- The triage runs behind a Temporal patch. Reason: an old history must replay with no triage run.

## Epics

The problem: a large task needs many PRs in a fixed order.

Decision: the split run of a task can make an epic. A plan step writes a plan of stories, and a person always approves it. The factory runs the stories as usual tasks on one epic branch. At the end, one PR merges the epic branch into the default branch. The settings are in "Epics" in `docs/PIPELINE.md`. The parts and the states are in "Life of an epic" in `docs/ARCHITECTURE.md`.

```mermaid
flowchart TD
    label["label factory"] --> split["split run: plan"]
    split -- "one story" --> usual["usual task"]
    split -- "more stories" --> review["plan review"]
    review -- approve --> branch["epic branch from the default branch"]
    branch --> wave["sync the epic branch, start the ready stories"]
    wave --> story["story: spec, code, review, QA, sync, merge into the epic branch"]
    story --> more{"all stories merged?"}
    more -- no --> wave
    more -- yes --> final["sync, then final PR to the default branch"]
```

### Split

- An epic comes only from the split run (`epic.autoSplit`). Reason: a person must not decide the size of the task before the work starts.
- The plan is a spec version of the epic, so the plan review uses the spec review. `specApproval` does not apply to it. Reason: the plan is the only point before the final PR where a person sees the approach.

### Stories

- An epic and a story are tasks. The epic runs in the task workflow of its issue, and starts each story as a child task workflow. Reason: runs, logs, review, Stop, Retry, and Cancel work with no new code.
- A story has no issue in the tracker. Reason: no noise in the tracker.
- The container of a story sees the epic branch as `origin/<base>`. Reason: the container scripts and the prompts need no change.
- `.ai-factory/` comes only from the default branch, also for a story. Reason: a story must not change the commands of the next stories.
- Two stories with a common area do not run at the same time, and `epic.maxParallelStories` limits the parallel stories. Reason: large merge conflicts, and all stories share the limits of the model provider.
- `epic.storyPr` selects if a story gets a PR. With `on_problem`, only a story with open blocking findings gets a PR, and the factory merges the other stories with no PR. Reason: each PR notifies the watchers and starts CI, and no person reads a story PR. With `always`, each story gets a PR, and the factory merges it.

### Epic branch

- A story merges as one squash commit, and only when it contains the current tip of the epic branch. Reason: the tree of the commit is the tree that the check passed.
- Before each new group of stories, the factory merges the default branch into the epic branch. It does not rebase. Reason: a rebase changes the commits of the merged stories.
- If a story merged commits of the default branch, its squash commit keeps the last such commit as a second parent. Reason: else GitHub shows the same conflict again on the final PR.
- The epic code runs in the task workflow, so the rules of "Workflow versions and replay" apply to it: a Temporal patch for a change of the order of the activities, and the replay test with the recorded epic histories.

## Repositories and trackers

### Project configuration

- Each target repository has an `.ai-factory/` folder with the pipeline, the check, and the prepare script. The factory reads it only from the default branch. Reason: a PR cannot change the commands that run on the runners.
- The image and the secrets of a project are not in `.ai-factory/`. The owner of the factory selects an environment template for each repository in `factory.yaml`. Reason: the owner controls what runs and which secrets it gets.

### Repository transfer

- The agent container gets no GitHub token. The factory keeps a bare mirror of each repository and moves the code with `git bundle`. See "Git data flow" in `docs/ARCHITECTURE.md`.
- The token goes to Git as an HTTP header in an environment variable, not in the arguments, the remote address, or a file.
- A shallow history goes to the container as a shallow bare repository. Reason: Git cannot pack a shallow history in a bundle.
- The finish script removes a `Co-authored-by` line only from the new commits of the agent. Reason: a rewrite of the base commits gives new SHAs, and the PR then conflicts with the base branch.

### Tasks in more than one repository

- The main repository has the issues, `.ai-factory/`, and the spec. Each repository in `with` is a checkout next to it. All repositories of a task can change, and the same rules apply to each.
- The task branch has the same name in all repositories. A repository can be in two places only with a different `branchPrefix`. Reason: one mirror cannot have two tasks with the same branch.
- With `withSelection: spec`, the spec agent selects the `with` repositories that a run gets. A repository with commits of the task stays in each run. Reason: large bundles cost time, and commits must not be lost.
- An agent can ask for a missing repository (`needs_repos`). The factory adds it and runs the same step again, one time for each pass.

### GitHub App access

- Each repository uses a GitHub App or a fine-grained token. An App is the better choice. See "GitHub access: an App or a token" in `docs/CONFIGURATION.md`.
- The factory gets an installation token for one repository only. It gets a new token before the expiry. Reason: a transfer must not start with a token that expires during it.
- A private App can be installed only on the account that owns it.

### Who can give a task

Reason: the text of an issue goes to an agent, and the agent has the model token, the project secrets, and open internet access. `SECURITY.md` gives the summary for the operator.

- A trusted author is a person with `author_association` `OWNER`, `MEMBER`, or `COLLABORATOR`. One function decides for the issue, the comments, the reviews, and the threads.
- A Bot is also trusted for an issue and an issue comment. Reason: a GitHub App writes as a Bot only on a repository where an admin installed it. A review and a review thread comment of a Bot never count. See [Who can start a PR round](#who-can-start-a-pr-round).
- The factory takes a labeled issue only from a trusted author. The agent gets only the comments of trusted authors.
- `authors: any` turns off the check for a repository. Reason: an App token does not see a private organization membership. In a private repository, the check gives little protection.
- Not protected: text that a trusted person copies from another place, and text that the agent reads in the repository or on the web.

### Tracker and CodeHost

- The factory separates the source of the tasks (`Tracker`) from the code host (`CodeHost`). Reason: the tasks can come from a tracker other than GitHub, and the code stays on GitHub.
- The identity of a task is the tracker and a text key, not a GitHub issue number. The branch, the spec path, and the workflow ID use the key.
- The tracker gets a small set of statuses, not the task state.

### Jira as a task source

- The trigger is a Jira status. Jira decides who can start a task, with a condition on the transition. The factory does not check the person. Reason: Jira has a login and permissions, and a second list in `factory.yaml` must be kept the same by hand.
- The tracker keeps no state. It reads the changelog of the issue each time.
- A move out of the trigger status before the PR exists cancels the task. A move of the factory account does not count. Reason: the factory moves the issue itself.
- A Jira comment of the factory converts Markdown to ADF. The factory makes each HTML tag plain text before the conversion. Reason: the library puts raw ADF of an `<adf>` block into the document.

## Runners, containers, and agents

### Runners

- A runner host is `local` or `ssh://user@host`. Docker uses the same commands for both. A remote host needs only Docker and an SSH account.
- The factory shares no folders with a container. It copies the input in and the result out. Reason: the code is the same for a local and a remote host.
- A repository selects runners with `runsOn`. An empty `runsOn` matches no runner.
- "No runners" is a wait state, not an error.
- `docker kill` stops a container. Reason: a kill of the `docker` client does not stop the process in the container.
- Each short `docker` command has a time limit (`commandSeconds`). The start of a container, the pull, and the agent run have no such limit. Reason: a `docker` command over a stalled SSH connection can wait with no end and keep the runner slot.
- An environment variable goes to `docker` as `--env NAME`. Reason: the value is not on the command line.
- The SSH key is a file in a dedicated read-only folder, never an environment variable. SSH refuses an unknown host key.

### Docker in a run

- An environment template can set `docker: true`. Each run then gets its own Docker daemon in a privileged sidecar. Reason: teams test with Testcontainers in CI, and the agent must run the same tests.
- The workspace never gets the Docker socket of the host.
- Caution: the agent can start a privileged container in its daemon and reach the kernel of the runner host. Set `docker: true` only for repositories with trusted issue authors.

### Runners on demand

- A runner on a cloud VM can have a `power` section. The factory starts the VM for a run and deallocates it after a period with no run. It does not create or delete VMs. Reason: the disk keeps the images and the caches, and a deallocated VM costs only the disks.
- The pool in memory owns the power state. The database has a copy for the dashboard.
- Azure gives no power state for some seconds after a change. The factory reads it as `unknown` and waits. Reason: an error for a missing state would fail the start of the VM, and Temporal would repeat the step.
- With no secret, the factory logs in as a managed identity with a federated credential. Reason: in a company tenant, a user cannot add a service principal. The role can only read, start, and deallocate VMs.

### Agent images

- The images contain only public tools: no private code and no secrets. Reason: the private code comes from the factory at the start of a run, and the secrets come as project secrets.
- The agent runs as a user that is not root. Reason: Claude Code refuses to skip the permission checks for root.
- The images in the registry are private. Reason: the licences of Claude Code and Copilot CLI give no permission to share copies.
- The image names include the registry. Reason: with no registry, Docker can pull a missing image from Docker Hub, where anyone can own the name.
- The factory container pulls the images for all runners. Reason: one registry login is sufficient.

### Project secrets

Reason: the tools of some projects need secret files and variables in the container. The settings are in "Project secrets" in `docs/CONFIGURATION.md`.

- Secret values are not in `factory.yaml`, not in the target repository, and not in the database.
- The owner of the factory grants a secret to an environment template, and a step lists the secrets that it needs. A repository cannot get more.
- The spec, plan, and triage steps get no project secrets. They get only the secrets of their read-only MCP servers.
- The check does not get the secrets. The factory removes the secret files after the agent.

### MCP servers for agents

- Only the owner of the factory defines a server and grants it to a repository. A step can only make the list smaller. Reason: a server with write tools is a channel to send data out, so a repository or a task branch must not add one.
- The spec, plan, and triage steps get only read-only servers with a `tools` list.
- The secret values go only to the agent command, in variables. No command line, file, prompt, or stored data has a value.
- Each agent gets exactly the servers of the step, not the MCP files of the repository, and each agent enforces the `tools` list.

### Agent sandboxing

- Each agent run uses its own container, with no host folders and no GitHub token. The factory removes it after the run.
- The agent runs with no permission prompts. The container makes this acceptable.
- Caution: do not say that the sandbox is secure. The container has open network access, the model token, and the project secrets, and it shares the kernel with the host. `SECURITY.md` lists the known gaps.

### Agent credentials

- The agent command gets only its own credential variables. The container start and the scripts do not get them. The redactor hides their values.
- Claude Code gets only the first variable of `claude.credentialEnv` that is set. Reason: with two credentials, Claude Code selects one by its own rules.
- The Copilot token has only the permission "Copilot Requests" and no access to the code. The built-in GitHub MCP server is off. Reason: the agent must not use GitHub.
- OpenCode does not read the project configuration. Reason: a project cannot add MCP servers or settings.
- The cost limit of a step: Claude Code applies it itself. For Copilot CLI and OpenCode, the factory calculates the cost and stops the run. One model call can go above the limit.

### Model levels and prompts

- A pipeline step names a model level, not a model. `factory.yaml` gives the model of each level for each agent. Reason: a change of the agent or the provider does not change the projects.
- The prompt has two parts: the contract and the role text. Only the factory writes the contract (the folders, the result files, no push, no protected files). A project can change only the role text.
- The factory writes the full prompt of each run to the run log. Nothing in the prompt is hidden from the project.

## Configuration

### Factory configuration

- `factory.yaml` contains only the names of the environment variables with the secrets. Reason: a token in a file can go to Git by mistake.
- The parts of the factory read the current configuration at each operation. They keep no copy. Reason: a reload applies to all parts at the same time.
- Each default value is only in `factory.defaults.yaml`. The code has no default value of a setting.

### Reload of factory.yaml

- The factory applies a changed `factory.yaml` with no restart. A text with errors is not applied. See "Reload of factory.yaml" in `docs/ARCHITECTURE.md`.
- The restart keys (the runners, the login, Temporal, `publicUrl`, the simulation) apply only after a restart. Reason: the factory makes these parts one time at the start.
- The factory reads the file at an interval, not with file system events. Reason: Kubernetes updates a mounted `ConfigMap` with a swap of a symbolic link, and the events are not reliable.
- A save sends the hash of the loaded file. A different file on the disk is a conflict. Reason: a save must not overwrite the change of another admin.
- Docker Compose mounts the folder of `factory.yaml`, not the file. Reason: a file mount binds the inode, and the save makes a new inode.
- With `FACTORY_CONFIG_READONLY=true`, the factory writes nothing. Reason: the Kubernetes install mounts a read-only `ConfigMap`.

### Pipeline layers

- The pipeline has four layers: the defaults, `factory.yaml`, the repository in `factory.yaml`, and `.ai-factory/pipeline.yaml`. See "Pipeline layers" in `docs/PIPELINE.md`. Reason: the owner can change the pipeline of one repository with no commit in it.
- The agent of a step: the step in a repository layer, then `agent` of the repository, then the step in the factory layer, then `agent` of the factory.
- `pipelineLimits` gives the highest values of the merged pipeline. A value above the limit is an error. Reason: the owner pays for the runs, and a silent change gives a run that the project did not expect.

## Dashboard and access

### Live data

- The dashboard reads the database through the API and gets change events from one stream. A page loads one time and again only after a change event or a reconnect.
- The board reads all unfinished tasks in one request and the finished tasks in pages. Reason: the unfinished tasks are few, and the finished tasks grow with no limit.

### Identity

The login mode comes from `authProviders`. See "Login and access" in `docs/ARCHITECTURE.md`.

- The `none` mode has no user list: each visitor is an admin with all rights. It needs a loopback host in `publicUrl`, else the factory does not start. Reason: an admin can get root on the host through a runner or an image.
- The `oidc` mode uses one or more OIDC providers.

### Access to repositories

- In the `oidc` mode, the roles from the claims decide who can view and approve the tasks of a repository. A user with no role has no rights.
- A user is the pair (provider, `sub`). The factory does not join users by email, and does not join a login account and a GitHub account.
- `flow: id-token` is for a provider that the factory host cannot reach. The browser sends the ID token with a same-origin `POST`, and the factory reads the keys of the provider from a local file.
- The session is a cookie. Reason: `EventSource` cannot send a header.
- A task that the user cannot view gives `404`. Reason: the answer does not show that the task exists.

### API tokens

- A tool that is not a browser reads the API with a token. A token is read-only, also when its owner is an admin.
- Only the `oidc` mode has tokens. Reason: in the `none` mode the API is open on a loopback address.
- A token keeps a copy of the roles of its owner from the last login. Reason: the factory gets no roles from the provider between two logins.
- The database keeps only an HMAC of the value. Reason: a copy of the database gives no usable token.
- An edit changes only the name and the repositories, with the same check as the creation, and keeps the value and the expiry. Only the owner can edit a token. Reason: a tool keeps its token when its repositories change.
- The Origin check covers each session request that changes data: `POST`, `PUT`, `PATCH`, and `DELETE`. Reason: a web page of another site must not change data with the cookie of the user.

### Email notifications

- The factory owns the profiles and the subscriptions. A user changes only their own profile, and only with a browser login. Reason: an API token is read-only.
- A profile keeps a copy of the roles from the last login. Reason: the factory gets no roles from the provider between two logins. The access check before each email uses this copy.
- An email goes when the attention reason of a task changes to a new reason that needs a person. The database keeps the last handled reason of each task, and one atomic statement records a new reason before the send. Reason: a restart or a second factory process must not send the same email again. A failed send is not repeated.
- The first start records the current reasons and sends no email. Reason: the factory must not send an email for each old task after an update.
- The notifier runs in the factory process after the change events of the database, not in the workflow. Reason: a replay of a workflow must not send email.
- The factory does not verify the email address. Reason: a confirmation email needs a second flow, and the email has only text about a task that the user can already view.

### MCP server

- `apps/mcp` is a separate application that calls the read API with the token of the user. Reason: the factory keeps all access checks, and the server cannot give more than the token.
- The HTTP mode is stateless and refuses a request from an origin that is not permitted. Reason: a web page must not call a local server.
- Each answer marks text that other people or agents wrote as untrusted. Reason: the answers go to a model.

## Code and development

### Technology

- The server and the dashboard use TypeScript. `packages/shared` gives the same types to both.
- The server runs on Node.js with Temporal. The database is PostgreSQL. The dashboard is Vue with Nuxt UI.
- One PostgreSQL server keeps the database of the factory and the databases of Temporal. Reason: one dump moves all data.
- The migrations are plain SQL files that the factory applies at the start. An applied file never changes.

### Layers of the factory code

The parts are in "Parts of the factory process" in `docs/ARCHITECTURE.md`.

- The core code does not call the simulation code. An agent declares its needs as traits, and the core reads the traits, not the class. Reason: a test with the simulated agent runs the same core code as a real agent.
- The commands use no HTTP code. The routes and the GitHub client have no business rules.
- The business types are in `domain/`. Reason: the GitHub client, the agents, and the HTTP code must not import the database code.
- `CodeHost` and `GitMirror` are interfaces. Only the start code and the tests make their classes.
- `Store` is a facade. A method that changes more than one row uses one transaction, and sends a change notification after the commit. Reason: a listener reads the new data, and a caller cannot forget the notification.

### Dogfooding

The factory develops its own repository. It must not weaken its own gates.

- Only a person changes `.ai-factory/` and `.github/workflows/`. See "Protected files".
- The check runs the gate tests with its own test config from `.ai-factory/`, and fails when a gate is missing, skipped, or failed. Reason: a task cannot turn off a gate with a change of the test config.
- The check fails when `.ai-factory/` is different from the base commit.
- CI runs the same check as the factory. Reason: a commit of a person and a task pass the same check.

### Gate tests

- The gate tests in `.ai-factory/gates/` check the invariants of the workflow: no code with no spec approval, a draft PR at the round limit, no PR after a change of protected files, no approval of an old spec version.
- They use the real workflow, the real activities, and the real configuration parsers. Only GitHub and PostgreSQL are fakes.
- They use only the stable interface of the workflow: the type, the signals, the states, the activity names and data. Reason: Temporal keeps these in the history, so a refactor cannot change them.

### CodeQL scan

- The list of the paths that the code scan does not scan is in a workflow file. Reason: a task cannot change `.github/workflows/`, so a task cannot hide its code from the scan.

### Factory image in the registry

- The factory container runs as root in Docker Compose. Reason: it has the Docker socket of the host, and the socket gives root access to the host anyway.
- Caution: an admin of the dashboard can get root on the host through a runner or an image. All published ports use `127.0.0.1`. See `SECURITY.md`.
- A host logs in to GitHub Container Registry with a classic token with only `read:packages`. Reason: the registry does not accept a fine-grained token.

### Kubernetes install

See `charts/ai-factory/README.md`.

- The factory pod has no Docker socket. The runners are `ssh://` hosts only. Reason: the socket gives root on the node, and the cluster is shared.
- The factory is one replica with the strategy `Recreate`. Reason: a second factory starts the same runs.
- The pod runs as a user that is not root, with a read-only root file system.
- `factory.yaml` is a read-only `ConfigMap`. A change does not restart the pod, because the factory reloads the file itself.
- The Temporal schema and namespace jobs are usual jobs, not Helm hooks. Reason: the hooks run in the wrong order, and an install with `--wait` waits for ever.

### Releases

- The application images get the tag `latest` only after a green CI run on `master`. Reason: a person commits to `master` with no PR.
- A release adds the version tag to the images of its commit. It builds no image. Reason: the release has the same bytes that passed the tests.

### Preflight of a factory image

- The factory does not deploy itself. A script of the host in `infra/` deploys a new image.
- The preflight of an image loads the configuration and connects to PostgreSQL and Temporal, and stops. It does no migration and starts no worker. Reason: it runs next to the working factory.

### Move of the data to another host

- The move uses a dump, not a copy of the volume files. Reason: the hosts can have different CPU architectures.
- The volume with the run logs and the Git mirrors moves too. Reason: with `github.write: false`, the task branches are only in the mirrors.
- The export stops the factory and Temporal. Reason: two factories with the same data run the same tasks.

## Open questions

These questions are open.

### Identity and access

- Does each task use the token of the person who started it, or one shared token?

### Corporate repositories

- Where do the secrets of corporate repositories stay, and where can the code go?

### Sandbox limits of the agent container

- Must the agent container get memory and process limits, dropped capabilities, a network allow-list, gVisor, or a micro-VM? The missing network limit is in "Known gaps" of `SECURITY.md`.

### Test of a configuration change

- The rule "read `.ai-factory/` only from the default branch" blocks a test before the merge. How can a person test a changed `.ai-factory/` before the merge?

### Removed label on GitHub

- If a person removes the label during a task, the dashboard only shows a mark. The final behavior is open.

### Reactions and notifications

- Reaction to a failed CI run of the PR.
- Chat or email notifications to a person.

### Status badge

- GitHub loads badge images with no login. A badge needs a route with no login on the public domain of the factory.

### Scale

- Pull runners: a second `Runner` implementation in which a runner pulls tasks from a queue.
- A shared image cache for Docker in a run.

### Agent state between spec reviews

- The Claude Code agent can add the session file to the checkpoint. Do it if the spec runs cost too much.

### Variables in the MCP settings of Copilot CLI

- Does Copilot CLI expand `${VAR}` in the MCP settings? If not, the factory must write the values in a file with the mode 600.

### Configuration

- A shared repository for company templates of `.ai-factory/`.
- One Jira site for many repositories.

### Rules to confirm

- The answer to the spec questions needs only the `view` access, and it can approve the spec. Must it need `approve`?
