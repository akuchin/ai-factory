# AI Factory: decisions

This file has the design decisions that are true now, with their reasons. The code is the source of truth for the details: if this file and the code are different, the code is correct.

Rules for this file:

- This file keeps only the large architecture decisions. Most changes add nothing to it. A feature or a story never gets its own section here.
- Add or change a decision only for these subjects:
  - a key point of the human in the loop: where the factory stops a task and waits for a person;
  - the infrastructure: the services, the deploy, the containers, the network;
  - the runners and the agents in them;
  - the database and Temporal, only when the decision is a rule for all the code (for example, a replay rule).
- Do not write how a feature works: its events, its edge cases, its access checks, its tables, or its routes. The code, the tests, `docs/ARCHITECTURE.md`, and `SECURITY.md` have them.
- Do not write a decision about the screens of the dashboard, the style of the code, the tools of the repository, or the text of a prompt.
- Write a decision and its reason. Change a decision in its place. Write each decision one time.
- Do not write dates, statuses, stages, issue or PR numbers, history, or approaches that were not selected.
- Do not describe how a part works. Write it in `docs/ARCHITECTURE.md`. Write the settings of a user in `docs/CONFIGURATION.md` and `docs/PIPELINE.md`, and the actions of a user in `README.md`, `docs/USAGE.md`, and `docs/OTHERS.md`.
- Do not copy a default value, a constant, a version, or a file, function, or migration name. The default values are in `apps/factory/factory.defaults.yaml`.
- Hosts and their scripts are in `infra/`, not in this file.

## Product

### Task source

- The factory reads tasks from GitHub Issues or from Jira. The PRs, the reviews, and the branches are always on GitHub.
- The factory polls the task source and GitHub. It has no webhook. Reason: a webhook needs a public address.

### Agent

- The agent is a coding agent program in headless mode in a container: Claude Code, Copilot CLI, or OpenCode. The agent and the model provider are configuration, not code.
- Licence constraint: a personal Claude subscription is only for the work of its owner. A factory for a team uses an API key or a cloud provider.

### Human in the loop

- A person approves the spec before the code step, or the pipeline approves it automatically (`specApproval`).
- The factory stops a task before the code step when the check already fails on the base commit. A person fixes the base branch and clicks **Retry**. Reason: the agent would get the failure as its own fault and use all fix rounds.
- A person approves the plan of an epic, or the pipeline approves it automatically (`epic.planApproval`).
- No person takes part in the code step. A review agent and a QA agent check the code.
- A person reviews and merges the PR on GitHub. The factory never merges a PR to the default branch.
- An agent can propose the first `.ai-factory/` of a repository (the onboarding run). A person reviews and merges it. Reason: an agent in the real environment finds commands that work there, but the scripts run on the runners with the project secrets after the merge.
- The factory gives "PR ready" only after the CI checks of the PR end, or after a time limit (`prChecks`). A failed check starts a CI round with no person, up to a limit, or waits for a person (`button`). Reason: the person reviews a PR with green CI.
- A "Request changes" review of the PR starts a new round of the same task. Reason: the fix keeps the branch, the PR, and the history of the task.

### Scale

- The number of parallel runs is the sum of the `slots` of the runners.
- The design target is 100 or more parallel tasks. Temporal and the `Runner` interface support it. At this load, the factory needs a paid model provider and pull runners.

## Tasks and Temporal

### Workflow engine

- The factory uses Temporal. One task is one workflow, and the workflow stays alive during a review of many days. Reason: reviews of many days need durable state, and the factory then has no state code of its own.
- Workflow code only decides the order of the steps. All work with the outside world is in activities. Reason: after a restart, Temporal runs the workflow code again from the saved history, and the code must give the same decisions.
- The workflow cannot read the database or the configuration. An activity reads them, and Temporal keeps the result in the history.
- An activity call that fails after all retries puts the task in `failed`, and "Retry" runs the call again. Reason: a failed workflow gets no signal, so the task would stop with no way to continue.

### Task state

- The workflow owns the task state. Activities write a copy to the database. The dashboard and the MCP server read the database, not Temporal.
- The factory finds the task of an issue in the database, not by the workflow ID. Reason: Temporal removes closed workflows after the retention period.

### Restart of the factory

- A run survives a restart of the factory. The agent process runs detached in its container, and the next attempt of the step connects to it again.
- The factory runs as one instance. Reason: the start must tell a container that nobody uses from a container that waits for a reconnect.
- A long activity (an agent step, a push, a sync) sends a heartbeat until it returns. Reason: Temporal starts an activity again when its time limit ends, so a slow activity with a short limit repeats with no end.
- An agent failure is a result, not an exception. The workflow repeats a run after an infrastructure error, up to a small limit, and then a person decides. Temporal repeats an activity after a restart or a lost worker. Reason: a restart must not use the attempts of a step, and an error that stays must not repeat many times.

### Workflow versions and replay

A workflow that started on old code must replay on new code. Each change of the workflow code keeps this rule, or the deploy waits for an empty factory.

- A change of the workflow code that changes the order of the activities uses a Temporal patch. Do not remove or rename a patch while a workflow that started before it can still run.
- A task keeps its merged pipeline and its start values for its full life. Reason: a replay and a retry must give the same result.
- The fallback values for a setting that an old saved pipeline does not have never change.
- Each change of the workflow code must pass the replay test with the recorded histories.
- A change that old workflows cannot replay needs a factory with no running task workflow. Stop the automatic deploy of the host before the merge.

## Spec and PR

### Spec review

- The approval contains the spec version. The workflow accepts it only for the version in the review. Reason: a page that was open during a revision can send an old version.
- The spec comments stay in the dashboard. GitHub gets only the approved spec, the code, the evidence with its screenshots, and the status.
- With `specApproval: questions`, the factory approves the spec after a timeout when nobody answers. Open comments stop this approval. A missing questions file is not "no questions". Reason: a lost file must not approve a spec.

### Wrong spec during the code step

- The agent does not change an approved spec. It reports the problem, pushes its work, and stops. A person with the `approve` access decides.

### Code step with review and QA

- The review agent and the QA agent start in new containers with no context from the code agent.
- At the round limit, a blocking finding gives a draft PR, and a person decides. A failed check gives `failed` and no PR.

### Check script and protected files

- The factory reads the check and the prepare script from the default branch and runs its own copy in the container. Reason: the agent can change each file in the container.
- A change in `.ai-factory/` or `.github/workflows/` is a blocking finding of the factory. Reason: these folders hold the checks of the work of the agent.

### Task branch

- The factory owns the task branch. The object store and the database have the durable copy of the branch, and the Git mirror is a cache. An unfinished branch does not go to GitHub before the PR, so `github.write: false` stays true and no person sees unfinished work. A push of a person to the task branch puts the task in `failed`. Reason: the factory must not remove the commits of a person.
- Before each push, the factory merges the base branch into the task branch. Only a conflict starts an agent run.

### GitHub writes

- `github.write: false` makes the factory read only.
- The GitHub client sends only the write requests in a fixed list. Reason: a bug or a wrong prompt cannot make other changes on GitHub.
- PR rounds need a GitHub App. Reason: the author of a PR cannot select "Request changes" on their own PR, so the PR must come from a bot.

## Epics

Decision: the split run of a task can make an epic. A plan step writes a plan of stories, and a person or the pipeline (`epic.planApproval`) approves it. The stories run on one epic branch. At the end, one PR merges the epic branch into the target branch of the epic (the default branch, when the epic has none). The parts and the states are in "Life of an epic" in `docs/ARCHITECTURE.md`.

- An epic and a story are tasks. The epic workflow starts each story as a child task workflow. Reason: runs, logs, review, Stop, Retry, and Cancel work with no new code.
- A story has no issue in the tracker. Reason: no noise in the tracker.
- `.ai-factory/` comes only from the default branch, also for a story. Reason: a story must not change the commands of the next stories.
- The factory merges the target branch into the epic branch. It does not rebase. Reason: a rebase changes the commits of the merged stories.

## Repositories and trackers

### Project configuration

- Each target repository has an `.ai-factory/` folder with the pipeline, the check, and the prepare script. The factory reads it only from the default branch. Reason: a PR cannot change the commands that run on the runners.
- The prepare script and the check of the bootstrap branch can run before the merge: an admin starts a run with no agent, and an onboarding run starts it for the files of its agent. The run gets no project secrets. Reason: a person with push access can change the bootstrap branch, and the branch is not protected.
- The image and the secrets of a project are not in `.ai-factory/`. The owner of the factory selects an environment template for each repository in `factory.yaml`. Reason: the owner controls what runs and which secrets it gets.

### Repository transfer

- The agent container gets no GitHub token. The factory keeps a bare mirror of each repository and moves the code with `git bundle`.
- The token goes to Git as an HTTP header in an environment variable, not in the arguments, the remote address, or a file.

### GitHub App access

- Each repository uses a GitHub App or a fine-grained token. An App is the better choice.
- The factory gets an installation token for one repository only.

### Who can give a task

Reason: the text of an issue goes to an agent, and the agent has the model token, the project secrets, and open internet access.

- On GitHub, only the issue label of the repository starts a task. Reason: only a person with write access can add a label.
- The factory takes a labeled issue and gives the agent the comments only from a trusted author: an owner, a member, a collaborator, or a GitHub App.
- `authors: any` turns off the check for a repository. Reason: an App token does not see a private organization membership.
- Not protected: text that a trusted person copies from another place, and text that the agent reads in the repository or on the web.

### Who can start a PR round

- A review and a review thread comment count only from a trusted person, never from a Bot. Reason: a "Request changes" review makes the factory change the code of an open PR, and a bot that reviews code would start a round for each review.

### Tracker and CodeHost

- The factory separates the source of the tasks (`Tracker`) from the code host (`CodeHost`). Reason: the tasks can come from a tracker other than GitHub, and the code stays on GitHub.

### Jira as a task source

- The trigger is a Jira status. Jira decides who can start a task, with a condition on the transition. The factory does not check the person. Reason: Jira has a login and permissions.

## Runners, containers, and agents

### Runners

- A runner host is `local` or `ssh://user@host`. Docker uses the same commands for both. A remote host needs only Docker and an SSH account.
- The factory shares no folders with a container. It copies the input in and the result out. Reason: the code is the same for a local and a remote host.
- The runners keep no state between runs. The factory keeps the state of a task, also the notes of the spec agent. Reason: a task can move to a different runner, and a lost runner loses no state.
- `docker kill` stops a container. Reason: a kill of the `docker` client does not stop the process in the container.
- A short `docker` command has a time limit, and the setup of a workspace has its own limit. Reason: a command over a stalled SSH connection can wait with no end, keep the runner slot, and use the time of the step.
- The SSH key is a file in a read-only folder, never an environment variable. SSH refuses an unknown host key.

### Docker in a run

- An environment template can set `docker: true`. Each run then gets its own Docker daemon in a privileged sidecar. Reason: teams test with Testcontainers in CI, and the agent must run the same tests.
- The workspace never gets the Docker socket of the host.
- Caution: the agent can start a privileged container in its daemon and reach the kernel of the runner host. Set `docker: true` only for repositories with trusted issue authors.

### Disk space of the runners

- The factory cleans the runner hosts through Docker. There is no timer on the host. Reason: a remote host needs only Docker, and a VM on demand is off most of the time.
- With too little space, the factory also removes the cache volumes of the projects. When this is not sufficient, the host gets no new runs. Reason: a cold cache costs only time, but a full disk stops a run in the middle and loses its cost.
- A VM on demand with a full disk stops, and the waiting run fails. Reason: a VM that waits for a person costs money.
- On the `local` host, the factory removes only its own objects. Reason: other programs use the same Docker.

### Runners on demand

- A runner on a cloud VM can have a `power` section. The factory starts the VM for a run and stops it (Azure: deallocates it) after a period with no run. It does not create or delete VMs. Reason: the disk keeps the images and the caches, and such a VM costs only the disks and the fixed IP address.
- The pool in memory owns the power state. The database has a copy for the dashboard.
- On Azure with no secret, the factory logs in as a managed identity with a federated credential. Reason: in a company tenant, a user cannot add a service principal. The role can only read, start, and deallocate VMs.
- On AWS, the factory uses the default login chain of the AWS SDK: an access key of an IAM user, or the role of its host. Reason: the same code works outside and inside AWS. The policy can only read all instances, and start and stop the runner VMs.

### Agent images

- The images contain only public tools: no private code and no secrets.
- The agent runs as a user that is not root. Reason: Claude Code refuses to skip the permission checks for root.
- An image with an agent CLI must stay private. Reason: the licences of Claude Code and Copilot CLI give no permission to share copies.
- Each run and each translation gets the agent CLI and the tools of the project from a tool cache on the runner host, not from an image. The factory has the agent image `ai-factory-base`, and `ai-factory-web`, which adds Chromium for browser tests. Chromium is not in the base image, because it makes the image two times larger for all projects. A project that needs system packages gives the text of a Dockerfile in its environment template, and the factory builds that image on the runner host. Reason: the project gets system packages with no registry and no second build system, and only the owner of the factory controls what runs. The base image has only small tools to read the attachments of an issue (for example, for a PDF), because an issue of each project can have these files. A large tool, such as `ffmpeg` for a video, goes into the image of the project, because most projects do not need it, and all projects would download it. An installer container installs them with mise into the cache, and copies them into a volume of the run. Reason: one base image with no agent CLI (`ai-factory-base`) serves all projects and can be public, and a new tool version needs no image build.
- The installer installs the tools only from the locks in the database (exact version, URL, and checksum for each platform). Only the factory, with `mise lock`, makes or replaces a lock. Reason: a checksum from the same source as the binary does not find a changed release, and a version text that is not complete must give the same build in all runs.
- Only the installer writes the tool cache. The agent gets only the copy of its run. Reason: with write access to a shared cache, one task can change the tools of all other tasks.
- The image names include the registry. Reason: with no registry, Docker can pull a missing image from Docker Hub, where anyone can own the name.

### Project secrets

- Secret values are not in `factory.yaml`, not in the target repository, and not in the database. `factory.yaml` contains only the names of the environment variables.
- The owner of the factory grants a secret to an environment template, and a step lists the secrets that it needs. A repository cannot get more.
- The spec, plan, and triage steps and the check get no project secrets.

### MCP servers for agents

- Only the owner of the factory defines a server and grants it to a repository. A step can only make the list smaller. Reason: a server with write tools is a channel to send data out.
- Each step gets the servers of its repository, also the steps before the spec approval. The owner limits a server with the permissions of its token and with `tools`. Reason: the factory cannot check that a server only reads data.
- Each agent gets exactly the servers of the step, not the MCP files of the repository.

### Agent sandboxing

- Each agent run uses its own container, with no host folders and no GitHub token. The factory removes it after the run.
- The agent runs with no permission prompts. The container makes this acceptable.
- Caution: do not say that the sandbox is secure. The container has open network access, the model token, and the project secrets, and it shares the kernel with the host. `SECURITY.md` lists the known gaps.

### Agent credentials

- Only the agent command gets the credential variables. The container start and the scripts do not get them.
- The Copilot token has only the permission "Copilot Requests". Reason: the agent must not use GitHub.
- The owner gives each repository a named agent with its own credential in `factory.yaml`. A project file can select only the agents of its repository. Reason: a personal subscription is only for the work of its owner.

### Model levels and prompts

- A pipeline step names a model level, not a model. `factory.yaml` gives the model of each level for each agent. Reason: a change of the agent or the provider does not change the projects.
- Only the factory writes the contract part of the prompt. A project can change only the role text.

## Configuration

### Reload of factory.yaml

- The factory applies a changed `factory.yaml` with no restart. The restart keys (the runners, the login, Temporal, `publicUrl`, the simulation, the object store) apply only after a restart.
- The factory reads the file at an interval, not with file system events. Reason: Kubernetes updates a mounted `ConfigMap` with a swap of a symbolic link, and the events are not reliable.
- Docker Compose mounts the folder of `factory.yaml`, not the file. Reason: a file mount binds the inode, and a save makes a new inode.

## Access

### Identity

- The `none` mode has no user list: each visitor is an admin with all rights. It needs a loopback host in `publicUrl`, else the factory does not start. Reason: an admin can get root on the host through a runner or an image.
- The `oidc` mode uses one or more OIDC providers. The roles from the claims decide who can view and approve the tasks of a repository.
- A user is the pair (provider, `sub`). The factory does not join users by email.

### API tokens

- A tool that is not a browser reads the API with a token. A token is read-only, also when its owner is an admin.
- The database keeps only an HMAC of the value. Reason: a copy of the database gives no usable token.

### MCP server

- `apps/mcp` is a separate application that calls the read API with the token of the user. Reason: the factory keeps all access checks, and the server cannot give more than the token.

## Infrastructure

### Technology

- The server and the dashboard use TypeScript. The server runs on Node.js with Temporal. The database is PostgreSQL. The dashboard is Vue with Nuxt UI.
- One PostgreSQL server keeps the database of the factory and the databases of Temporal. Reason: one dump moves all data.
- The migrations are plain SQL files that the factory applies at the start. An applied file never changes. The factory applies each file that the database does not have, with no order check. Reason: epics run in parallel, and two branches can take numbers in a different order than the deploy.

### Dogfooding

The factory develops its own repository. It must not weaken its own gates.

- Only a person changes `.ai-factory/` and `.github/workflows/`.
- The check fails when `.ai-factory/` is different from the base commit, or when a gate test is missing, skipped, or failed.
- The gate tests use the real workflow and only the stable interface of the workflow: the type, the signals, the states, the activity names and data. Reason: Temporal keeps these in the history, so a refactor cannot change them.
- CI runs the same check as the factory.

### Factory image in the registry

- The factory container runs as root in Docker Compose. Reason: it has the Docker socket of the host, and the socket gives root access to the host anyway.
- Caution: an admin of the dashboard can get root on the host through a runner or an image. All published ports use `127.0.0.1`.
- A host logs in to GitHub Container Registry with a classic token with only `read:packages`. Reason: the registry does not accept a fine-grained token.

### Kubernetes install

- The factory pod has no Docker socket. The runners are `ssh://` hosts only. Reason: the socket gives root on the node, and the cluster is shared.
- The factory is one replica with the strategy `Recreate`. Reason: a second factory starts the same runs.
- `factory.yaml` is a read-only `ConfigMap`. The factory reloads it itself and writes nothing.
- The Temporal schema and namespace jobs are usual jobs, not Helm hooks. Reason: the hooks run in the wrong order, and an install with `--wait` waits for ever.

### Releases

- The application images get the tag `latest` only after a green CI run on `master`. Reason: a person commits to `master` with no PR.
- A release adds the version tag to the images of its commit. It builds no image. Reason: the release has the same bytes that passed the tests.

### Preflight of a factory image

- The factory does not deploy itself. A script of the host in `infra/` deploys a new image.
- The preflight of an image loads the configuration, connects to PostgreSQL and Temporal, reads the list of applied migrations, and stops. It applies no migration and starts no worker. It fails when the database has a migration that the image does not have. Reason: it runs next to the working factory.

### Move of the data to another host

- The move uses a dump, not a copy of the volume files. Reason: the hosts can have different CPU architectures.
- The volume with the logs of finished runs and the Git mirrors moves too. Reason: with the `file` store, it has the durable copy of the task branches.
- The task branches, the logs of finished runs, and the screenshots can go to an object store (Azure or S3). The log of an active run is in PostgreSQL until it moves to the store. Reason: the data volume can be lost, and the factory cannot make this data again.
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

- The rule "read `.ai-factory/` only from the default branch" blocks a test before the merge. Only the bootstrap branch has a test now. How can a person test a changed `.ai-factory/` in another PR before the merge?

### Removed label on GitHub

- If a person removes the label during a task, the dashboard only shows a mark. The final behavior is open.

### Reactions and notifications

- Chat notifications to a person.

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
