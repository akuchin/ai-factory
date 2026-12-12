# AI Factory

AI Factory moves a task from a GitHub issue to a pull request (PR). You add a label to an issue. The factory starts coding agents (Claude Code, Copilot CLI, or OpenCode) in Docker containers and shows their work on a dashboard.

A task goes through steps: a spec, a plan, the code, a check, a review, and a QA run. A person approves the spec in the dashboard. The factory opens the PR, and it does a new round when a reviewer selects "Request changes". A large task becomes an epic with stories. [Temporal](https://temporal.io) keeps the state of each task, so a restart continues from the last step.

Status: stage 3, a pet project of one author. The factory develops its own repository. Each repository can configure its pipeline in `.ai-factory/pipeline.yaml`. See `docs/ARCHITECTURE.md` for the parts and `docs/DECISIONS.md` for the design decisions.

Before you start the factory with real agents, read `SECURITY.md`. An agent runs with all permissions in its container and gets the tokens of its run.

## Requirements

- Docker with Docker Compose 2.23.1 or later.
- Node.js 24 and pnpm 12, for `sim:seed`, development, and tests.

## Quick start with the simulated agent

The simulated agent and runner write test events and start no containers. You need no Claude token and no agent image. The factory reads one GitHub repository and writes nothing to it.

1. Use a test repository on GitHub with at least one commit. Make the label of the factory:

   ```sh
   gh label create factory-dev -R <you>/<test-repo>
   ```

2. Make a fine-grained token for this repository only, with **Contents**, **Issues**, and **Pull requests**: Read-only. Set it in your shell: `export MY_REPO_GITHUB_TOKEN=github_pat_...`.
3. Make the configuration:

   ```sh
   mkdir -p config
   cp compose.override.example.yaml compose.override.yaml
   ```

   ```yaml
   # config/factory.yaml
   publicUrl: http://localhost:8080
   gitAuthor: { name: Your Name, email: you@example.com }
   github: { write: false }
   repositories:
     - repo: <you>/<test-repo>
       tokenEnv: MY_REPO_GITHUB_TOKEN
       label: factory-dev
       runsOn: [sim-1]
   ```

4. Build and start the factory. The factory image of the author is private, so Docker Compose builds it from the source:

   ```sh
   docker compose up -d --build --wait
   ```

5. Make a test issue (see [Make test issues with `sim:seed`](#make-test-issues-with-simseed)), and open http://localhost:8080:

   ```sh
   pnpm install
   pnpm sim:seed --repo <you>/<test-repo> simple
   ```

For real agents, continue with [Configure](#configure).

## Configure

1. Make `factory.yaml` in the folder `config/` of the repository (`mkdir -p config`). Git ignores this folder. Docker Compose mounts the whole folder, because a save through the API renames a new file over `factory.yaml`. If your `factory.yaml` is in the root folder of the repository, move it to `config/` before the next start: `mkdir -p config && mv factory.yaml config/`. A save through the API keeps the old file in `config/history/` (the newest `settingsHistory` versions) and gives the new file the owner and the mode of the old file, so you can still edit it on the host. Write only the keys that you change: the factory reads `apps/factory/factory.defaults.yaml` first and then `factory.yaml` over it, as `values.yaml` in Helm. `factory.defaults.yaml` shows all keys, their default values, and examples. A minimal file:

   ```yaml
   publicUrl: http://localhost:8080
   gitAuthor:
     name: Your Name
     email: you@example.com
   agent: claude-code
   github:
     write: true
     apps:
       personal: { appIdEnv: FACTORY_APP_ID, privateKeyEnv: FACTORY_APP_KEY }
   repositories:
     - repo: your-name/your-repo
       app: personal
       runsOn: [local-docker]   # runner labels: a run uses only a runner with all of them (see "Runner labels")
   runners:
     - { name: local-docker, type: docker, slots: 1 }
   ```

   An object merges key by key. A list replaces the default list. `defaults` gives the values of each repository, environment, and runner. `pipeline` gives the pipeline of all repositories (see "Pipeline layers" in `docs/PIPELINE.md`).

2. The factory uses `gitAuthor` for the commits of the agents.
3. Add the target repositories. See [Add a repository](#add-a-repository).
4. Get the Claude Code token. The command opens a browser and shows a token that starts with `sk-ant-oat`.

   ```sh
   claude setup-token
   ```

5. Set the token variables in your shell, for example in `mise.local.toml`. Git must not track this file.

   ```toml
   [env]
   CLAUDE_CODE_OAUTH_TOKEN = "sk-ant-oat..."
   MY_REPO_GITHUB_TOKEN = "github_pat_..."
   ```

   Only the `claude` command in the agent container gets `CLAUDE_CODE_OAUTH_TOKEN`. The GitHub tokens stay in the factory.

   For Copilot CLI (`agent: copilot-cli`), make a fine-grained personal access token on GitHub: **Settings** > **Developer settings** > **Fine-grained tokens**. Select your account as **Resource owner** and **Public repositories (read-only)**. On the **Account** tab, add only **Copilot Requests**. Set the variable that `copilot.credentialEnv` names. If `compose.yaml` does not pass it, add it to `compose.override.yaml`. Only the `copilot` command gets the token, as `COPILOT_GITHUB_TOKEN`.

   For OpenCode (`agent: opencode`), set the key variable of your model provider, for example `OPENAI_API_KEY`, and set `opencode.models` to `provider/model` IDs of that provider (`openai/gpt-6.1-sol`). The compose file passes `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, and `OPENROUTER_API_KEY`. For another variable, add it to `compose.override.yaml` and to `opencode.credentialEnv`. The `opencode` command gets each variable that is set.

6. Get the agent images. The workflow `Images` builds them in GitHub Container Registry of the repository (`ghcr.io/<owner>/<repo>/<name>:1`) when a file in `infra/images/` changes, for `linux/amd64` and `linux/arm64`. In a fork, the workflow pushes to the registry of the fork. The packages are private: the factory needs a registry login to pull them (see [Private agent images](#private-agent-images)). To build them on your machine (for example, to test a change of a Dockerfile with `pull: never`):

   ```sh
   pnpm images              # all images
   pnpm images agent-node   # one image
   FACTORY_IMAGE_REGISTRY=ghcr.io/you/ai-factory pnpm images   # the names of your registry
   ```

   The default names are `ghcr.io/akuchin/ai-factory/<name>:1`. Only the author can pull them. With the default `pull: missing`, a runner uses the image of `pnpm images` on its host and does not pull it. For a remote runner, push the images to your registry and set `image` in `factory.yaml`.

   `agent-base` is the base image: Node.js, Git, Claude Code, Copilot CLI, OpenCode, and `mermaid-check`. The other images are examples of project images. They start from the base image and add the tools of one project:

   - `agent-node`: pnpm, shellcheck, and Helm for Node.js projects, for example this repository.
   - `agent-java25-gradle`: Azul Zulu JDK 25 and `mongod` for Java projects with Gradle.
   - `agent-rust-tauri`: Rust, pnpm, and the Tauri libraries for a Tauri application.
   - `agent-rust-gpui`: Rust, the GPUI libraries (X11, Wayland, Vulkan, fonts), and the `docker` client.
   - `agent-akamai`: Python 3.12 with uv, Terraform, shellcheck, Java 17, the Akamai CLI with its packages, and the Sandbox Client. Only public tools: no private code.

   A remote runner host needs only Docker. Set `pull: always` on its runner in `factory.yaml`: then each run gets the newest image.

### Private agent images

The agent images contain Claude Code and Copilot CLI. Their licenses give no permission to share copies of them, so keep the packages private. Each Docker runner pulls the image with the docker client of the factory container, also for an `ssh://` host. Thus one login in the factory container is sufficient for all runners.

1. Make a classic personal access token on GitHub: **Settings** > **Developer settings** > **Personal access tokens** > **Tokens (classic)** > **Generate new token (classic)**. Select only the scope `read:packages`. Set an expiration date. GHCR does not accept a fine-grained token.
2. Write the login to `~/.ai-factory/docker/config.json`. The `docker:cli` container has no credential helper, so the login goes into the file and not into the keychain of macOS. The command asks for the password: paste the token.

   ```sh
   mkdir -p ~/.ai-factory/docker && chmod 700 ~/.ai-factory/docker
   docker run --rm -it -v ~/.ai-factory/docker:/root/.docker docker:29.8.2-cli docker login ghcr.io -u <your-github-login>
   chmod 600 ~/.ai-factory/docker/config.json
   ```

3. Restart the factory: `pnpm run up`. `compose.yaml` mounts the folder on `/docker` and sets `DOCKER_CONFIG=/docker`. Set `FACTORY_DOCKER_DIR` to use another folder.
4. Make sure that the pull works:

   ```sh
   docker compose exec factory docker pull ghcr.io/<owner>/<repo>/agent-base:1
   ```

The file contains the token in base64, not encrypted. When the token expires, do step 2 again with a new token. On a factory server, you can use the same token for the factory image (see `infra/hetzner-factory/README.md`).

### Add a repository

Each repository has an entry in `repositories` in `factory.yaml`:

```yaml
repositories:
  - repo: your-name/your-repo      # owner/name on GitHub
    app: personal                  # the GitHub App from github.apps. Or tokenEnv (see below). Set only one
    # tokenEnv: MY_REPO_GITHUB_TOKEN # the NAME of the variable with the GitHub token, not the token
    label: factory                 # the factory takes the issues with this label. Default: factory
    authors: trusted               # trusted: owner, member, collaborator, or Bot. any: all authors. Default: trusted
    runsOn: [local-docker]         # the runner labels. Empty: "No runners" (see "Runner labels")
    environment: rust-tauri        # a template from "environments". No value: the image of the agent
    agent: copilot-cli             # optional: the agent of this repository. No value: "agent" of the factory
    gitAuthor:                     # optional: the Git author of this repository. No value: gitAuthor of the factory
      name: Your Name
      email: you@example.com
    branchPrefix: factory/tools    # the task branches are factory/tools/<issue>. Default: factory
    commitMessage:                 # optional: the "commit message pattern" of the GitHub ruleset. No value: no check
      pattern: '^\s*(?i)((([A-Z0-9]{2,10}-[0-9]{2,10})|TECH|CI)|(\[(TECH|CI)\])|(Merge|Revert)).*'

environments:
  rust-tauri:
    image: ghcr.io/akuchin/ai-factory/agent-rust-tauri:1   # the container image for the agent
    volumes:                            # Docker volumes on the runner host that keep the build caches
      - name: factory-cache-rust-tauri
        path: /cache
      - name: factory-cargo-registry
        path: /usr/local/cargo/registry
    docker: false                       # true: each run gets its own Docker daemon, for example for Testcontainers

github:
  write: false   # false: read only, the branch stays in the factory. true: push, PR, labels, comments
  apps:          # GitHub Apps by name. The values stay in the variables
    personal:
      appIdEnv: FACTORY_APP_ID          # the NAME of the variable with the App ID
      privateKeyEnv: FACTORY_APP_KEY    # the NAME of the variable with the private key (PEM, or PEM in base64)
```

With `commitMessage.pattern`, the factory puts the task prefix before each of its commit messages and PR titles that do not match, and it adds the prefix to the commits of the agent. The prefix is the Jira key, or group 1 of the match of the GitHub issue title (`TECH Bump node` gives `TECH`). The factory does not start an issue with a title that does not match: it writes one comment, and the task starts at the next poll after you change the title. With no pattern, the prompt of a Jira task still tells the agent to start each commit message with the Jira key, but the factory does not check it.

#### Add a repository from the dashboard

An admin can add, change, copy, and remove a repository on the **Repositories** page, with no edit of the whole file. A user who is not an admin sees no button.

1. Select **Add repository**.
2. **Access**: select a GitHub App from `github.apps` and the repositories of its installations. The dialog links to the settings of each installation, to add a repository to the App on GitHub. Or give the name of the token variable (`tokenEnv`) and the `owner/name`. Give the name of the variable, never the token.
3. **Checks**: the dialog checks each repository before the save. **Create label** and **Bootstrap `.ai-factory/`** (a PR with a start `.ai-factory/` folder) need `github.write: true`.
4. **Fields**: set the label, the runner labels, the agent, the environment, the authors, and the access lists. The tab **Advanced YAML** shows the same item as YAML.
5. **Preview**: read the diff, the errors, and the keys that need a restart. **Save** writes the file as the Settings page does: the comments stay, the old file goes to the history, and a change of the file by another person gives a conflict message.

**Bootstrap `.ai-factory/`** opens one PR from the branch `ai-factory/bootstrap` with a start `pipeline.yaml` and `check.sh`. A second click gives the open PR. The factory does not merge the PR, and it refuses when the default branch already has `.ai-factory/pipeline.yaml`. The template `check.sh` fails until you complete it. The repository check stays red until you merge the PR, because a task reads `.ai-factory/` only from the default branch.

On a card, **Edit**, **Duplicate**, **Remove**, and **Export** work on one repository. **Remove** is not possible while the repository has unfinished tasks. **Export** and **Import** copy items as YAML (`repositories.yaml`): "As written" keeps the text of the file, "Resolved" adds the defaults. **Import** shows the state of each item (`new`, `changed`, `identical`, or an error) and lets you choose to add, replace, or skip it before the preview.

### Jira as the task source

A repository with `jira` settings takes its tasks from Jira Cloud. The PRs and the reviews stay on GitHub.

1. Make a Jira account for the factory (the bot) and an API token for it. Put the email and the token in two environment variables of the factory.
2. Add the site and the repository settings in `factory.yaml`:

```yaml
jira:
  sites:
    example:
      url: https://example.atlassian.net
      emailEnv: FACTORY_JIRA_EMAIL      # the NAME of the variable with the email of the bot
      tokenEnv: FACTORY_JIRA_TOKEN      # the NAME of the variable with the API token

repositories:
  - repo: your-name/your-repo
    app: personal
    jira:
      site: example
      project: PROJ                     # the Jira project key
      # filter: issuetype = "AI-Factory"   # optional JQL condition. The poll and the check of the transitions use only these issues
      # statuses: { trigger: AI-FACTORY, review: FOR REVIEW, merged: ACCEPTANCE }   # the defaults. merged: "" sets no status
```

3. Change the Jira workflow of the project:
   - Add a condition on the transition to the trigger status, so that only the people who may start a task can use it. The factory does not check who moved the issue: it takes each issue in the trigger status, and all its comments.
   - Add a post function on this transition that assigns the issue to the bot account.
   - Add a transition from the trigger status back to an earlier status. A person uses it to cancel a task before the PR.
   - Add a transition from the review status to the trigger status. The factory uses it for the PR rounds.
   - Give the transitions of the factory (trigger → review, review → trigger, review → merged) no required fields.
4. Open the Repositories page. The row "Jira" checks the login, the project, the 3 statuses, and the 3 transitions. A transition with no issue in its source status gets a note, not an error.

The configuration check refuses a site that is not in `jira.sites`, two repositories with the same site, project, and filter, and the same trigger and review status.

The factory adds a link to the task page on the issue. The labels `factory-needs-you` and `factory-failed` show the states that need a person. To color the cards, use a JQL rule such as `labels = factory-needs-you`.

A cancelled task does not start again when a person moves the issue back. Use "Retry" on the task page.

### GitHub access: an App or a token

Each repository selects its access to GitHub: `app` or `tokenEnv`.

- `app`: the factory uses a GitHub App. The factory gets an installation token for each repository itself. The token is valid for 1 hour and can see only this repository. The PRs, the comments, and the labels come from `<app>[bot]`. Then the author of the issue can select "Request changes" on the PR.
- `tokenEnv`: the factory uses a fine-grained personal access token. The PRs come from the owner of the token.

Use `app` when you can. Use `tokenEnv` when the organization does not let you install an App.

To add a repository with an App:

1. Make the App one time for each owner of repositories. The skill `github-app` tells the steps.
   - **Permissions**: Contents, Issues, and Pull requests — Read and write. **Webhook**: not active.
   - **Where can this GitHub App be installed?**: **Only on this account**. A private App can be installed only on the account that owns it. An organization needs its own App.
2. Install the App on the repository: **Install App** → **Only select repositories**. To add a repository later, select **Configure** on the installation.
3. Add the App to `github.apps` and set its two variables in your shell and in `compose.override.yaml`, as in steps 3 and 4 below.
4. Add the entry to `repositories` with `app: <name>`.
5. Start the factory again with `pnpm run up`. The page "Repositories" shows if the App is installed and has the permissions.

To add a repository with a token:

1. Make a fine-grained GitHub token at **GitHub → Settings → Developer settings → Fine-grained tokens**. The skill `repo-token` fills the form for you and does steps 3 and 4: ask the agent "make a token for <owner/repo>".
   - **Repository access**: select **Only select repositories** and select only this repository.
   - **Permissions** for `github.write: true`: Contents, Pull requests, and Issues — Read and write.
2. Add the entry to `repositories` in `factory.yaml`. Use a new variable name in `tokenEnv`, for example `MYREPO_GITHUB_TOKEN`.
3. Set the variable in your shell, for example in `mise.local.toml`.
4. Add the variable to the `factory` service in `compose.override.yaml`. Git ignores this file, and Docker Compose merges it over `compose.yaml`. Make it from `compose.override.example.yaml` the first time. If you do not do this step, the factory container does not get the token.

   ```yaml
   services:
     factory:
       environment:
         MYREPO_GITHUB_TOKEN: ${MYREPO_GITHUB_TOKEN:-}
   ```

5. Start the factory again. `pnpm restart:factory` is not sufficient, because it does not read the new variables.

   ```sh
   pnpm run up
   ```

6. Optional: add `.ai-factory/pipeline.yaml` to the repository. See [Configure a repository](#configure-a-repository).

### A task in more than one repository

A repository can list more repositories in `with`. The issues and `.ai-factory/` stay in the main repository. The agent can change all repositories of the task.

```yaml
repositories:
  - repo: your-org/edge-tools        # the main repository: issues, label, pipeline, spec
    tokenEnv: AKAMAI_TOOLS_GITHUB_TOKEN
    environment: akamai-tools
    with:
      - your-org/edge-terraform      # in /work/repo/edge-terraform
      - your-org/edge-workers
      - repo: your-org/edge-sandboxes
        path: edge-sandboxes            # optional: the folder in /work/repo. Default: the repository name
        tokenEnv: SANDBOXES_GITHUB_TOKEN         # optional: app or tokenEnv. Default: the access of the main repository
        description: Sandboxes for tests         # optional: tells the spec agent what it is for. Default: the GitHub description
        always: true                             # optional: each run gets it, also with pipeline.withSelection: spec
```

- Each repository in `with` is a separate Git checkout in `/work/repo/<path>`, on the same task branch `<branchPrefix>/<issue>` of the main repository. The default `branchPrefix` is `factory`.
- The main repository ignores these folders. The factory writes them in `.git/info/exclude` of the main checkout.
- The factory opens a PR in each repository that has new commits. The PR of the main repository closes the issue and lists the other PRs. A "Request changes" review of any PR of the task starts a PR round. For a PR in a `with` repository, the role of the reviewer in that repository decides.
- A repository can be in `repositories` and in a `with` list, or in two `with` lists, only when each place has a different `branchPrefix`. Two places with the same prefix give two tasks with the same branch name. Example: set `branchPrefix: factory/edge` on `your-org/edge-tools`, and `your-org/edge-workers` can also be a repository of its own with the default `factory`. A change of `branchPrefix` applies only to new tasks.
- The access of each repository needs the same permissions as the access of the main repository. A repository of another owner needs its own App or a token.
- The check of the pipeline runs in `/work/repo`. The file `/work/in/with.tsv` lists the checkouts: path, repository, base branch, branch tip, and start commit.

### Project secrets

Some projects need secrets in the container, for example `~/.edgerc` of Akamai. The factory gives them in three parts:

```yaml
# factory.yaml
secrets:
  akamai-edgerc:
    file: /secrets/akamai/.edgerc        # a path in the factory container
  akamai-debug-client:
    env: AKAMAI_DEBUG_CLIENT             # a variable of the factory
environments:
  akamai-tools:
    image: ghcr.io/akuchin/ai-factory/agent-akamai:1
    files:
      - secret: akamai-edgerc
        path: /home/agent/.edgerc        # the path in the agent container
    env:
      AKAMAI_DEBUG_CLIENT: akamai-debug-client   # the variable in the agent container
```

```yaml
# .ai-factory/pipeline.yaml of the repository
steps:
  code:
    secrets: [akamai-edgerc]
  qa:
    secrets: [akamai-edgerc]
```

1. Put the secret files in `~/.ai-factory/secrets/` on the factory machine. `compose.yaml` mounts this folder on `/secrets`, read only. The variable `FACTORY_SECRETS_DIR` sets another folder.

   ```bash
   mkdir -p ~/.ai-factory/secrets/akamai && chmod 700 ~/.ai-factory/secrets
   cp ~/path/to/factory.edgerc ~/.ai-factory/secrets/akamai/.edgerc && chmod 600 ~/.ai-factory/secrets/akamai/.edgerc
   ```

2. For a secret with `env`, set the variable in your shell (for example in `mise.local.toml`) and add it to the `factory` service in `compose.override.yaml`.
3. Restart the factory: `pnpm run up`. Not `pnpm up`: it is the pnpm command `update`.

- A step gets only the secrets in its list, and only if the template grants them. The spec step gets no secrets.
- The prepare script and the agent get the secrets. The check of the factory does not get them.
- The run log hides the values. The container has open network access, so the agent can read and send the secrets. Give only the secrets that a step needs, with the lowest permissions.
- The repository of the project documents which secrets it needs and their permissions. For the Akamai workspace: `.ai-factory/README.md` in `edge-tools`.

### MCP servers for agents

An agent can use MCP tool servers, for example for Jira, Confluence, or Figma. You define the servers one time in `factory.yaml` and grant them to the repositories:

```yaml
# factory.yaml
secrets:
  figma-token:
    env: FIGMA_TOKEN
  jira-a-token:
    env: JIRA_A_TOKEN
mcpServers:
  figma:                                  # stdio: the agent container starts the command
    command: [npx, -y, "figma-developer-mcp@0.13.2", --stdio, --no-telemetry]
    env:
      FIGMA_API_KEY: "${secret:figma-token}"
    readOnly: true                        # the server only reads data
    tools: [get_figma_data]               # the agent can use only these tools. No list: all tools
  atlassian:                              # remote: the agent connects to the URL
    url: https://mcp.atlassian.com/v2/mcp
    headers:
      Authorization: "Basic ${secret:jira-a-token}"
repositories:
  - repo: your-name/your-repo
    app: personal
    mcp: [figma, atlassian]               # the servers of this repository. No value: no server
```

```yaml
# .ai-factory/pipeline.yaml of the repository (optional)
steps:
  review:
    mcp: []                               # the review step gets no server
```

1. Add each token as a project secret (see [Project secrets](#project-secrets)), and refer to it with `${secret:<name>}` in `env` or `headers`. Do not write a token in `factory.yaml`.
2. Add the servers to `mcpServers` and their names to `mcp` of each repository that needs them.
3. Optional: in `.ai-factory/pipeline.yaml`, set `steps.<step>.mcp` to give a step fewer servers. A repository cannot add a server. See [mcp](docs/PIPELINE.md#mcp).
4. A stdio server runs in the agent container: the image must have its command (`npx`, `uvx`).

- A step gets all servers of its repository. The spec, plan, and triage steps get only the servers with `readOnly: true` and a `tools` list.
- Claude Code, Copilot CLI, and OpenCode get exactly these servers. They ignore the MCP files of the repository (`.mcp.json`, `.github/mcp.json`, `opencode.json`).
- The factory reads the servers at the start of each step. A change of `factory.yaml` applies from the next step, with no restart.
- The agent gets the token values in the variables `FACTORY_MCP_<NAME>` and can read them. The answers of a server are untrusted text. Give only read-only servers and tokens when you can. See `SECURITY.md`.

### Other settings in `factory.yaml`

`apps/factory/factory.defaults.yaml` tells about each key and gives its default value.

| Setting | Meaning |
|---|---|
| `docsUrl` | The address of the documentation. The dashboard header shows a "Docs" link to it, before the user menu. An `http://` or `https://` URL. The default is `https://ai-factory.kuca.dev/docs/`. `null` hides the link. A change shows after a reload of the page, with no restart. |
| `agent` | `claude-code`, `copilot-cli`, `opencode`, or `simulated`. The simulated agent needs no tokens and no containers. `agent` of a repository replaces it for that repository. |
| `claude.models` | The model of each model level (`x-strong`, `strong`, `base`, `light`) for Claude Code. The defaults are `fable`, `opus`, `sonnet`, and `haiku`. See "Model levels" in `docs/PIPELINE.md`. |
| `claude.credentialEnv` | The names of the variables with the Claude credentials. The factory gives the first variable that is set to the agent container. |
| `copilot.models` | The model of each model level for Copilot CLI: a Copilot model ID. The defaults are `claude-opus-5.5` (`x-strong` and `strong`), `claude-sonnet-5.5`, and `claude-haiku-5.5`. |
| `copilot.credentialEnv` | The names of the variables with the Copilot token. The default is `COPILOT_GITHUB_TOKEN`. The container gets the value as `COPILOT_GITHUB_TOKEN`. |
| `opencode.models` | The model of each model level for OpenCode: a `provider/model` ID. The defaults are `anthropic/claude-fable-5-2` (`x-strong`), `anthropic/claude-opus-5-5` (`strong`), `anthropic/claude-sonnet-5-5` (`base`), and `anthropic/claude-haiku-5-5` (`light`). |
| `opencode.credentialEnv` | The names of the variables with the provider keys. The defaults are `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, and `OPENROUTER_API_KEY`. The container gets each variable that is set, with its own name. |
| `github.write` | `false`: the factory only reads GitHub, and the task branch stays in the factory. `true`: the factory pushes the branch, opens the PR, and sets the labels and comments. |
| `github.apps` | GitHub Apps by name: `appIdEnv` and `privateKeyEnv`. A repository selects one with `app`. See [GitHub access](#github-access-an-app-or-a-token). |
| `runners` | `type: docker` with `host: local` or `host: ssh://user@host`. `slots` is the number of parallel runs. `labels` is a list of texts: see [Runner labels](#runner-labels). A `docker` runner can have `power`: see [Runners on demand](#runners-on-demand). `commandSeconds` (default 300) is the time limit of a short `docker` command (copy, inspect, remove, health check). After it, the factory stops the command and shows an error. The agent run, the check, the start of a container, and the image pull have no such limit. Example: `commandSeconds: 600` on a runner with a slow SSH link. A change needs a restart. |
| `repositories[].authors` | `trusted` (default): the factory takes issues, comments, and reviews only from an owner, a member, a collaborator, or a Bot. `any`: from all authors. Use `any` in a private repository where the members have a private organization membership: a GitHub App cannot see it. On a public repository `any` is a risk, and the factory logs a warning. |
| `repositories[].runsOn` | The runner labels of the repository: see [Runner labels](#runner-labels). |
| `mcpServers`, `repositories[].mcp` | The MCP servers of the agents and the servers of each repository: see [MCP servers for agents](#mcp-servers-for-agents). |
| `reconnectSeconds` | The seconds after a start of the factory in which a step connects again to the agent run that the restart kept. After this time the factory removes the containers that no step took. The default is 120. |
| `apiTokens` | `dayChoices`: the lifetimes in days of a new API token (default `[7, 30, 90, 365]`). `neverExpires`: `true` permits a token with no expiry. `maxPerUser`: the most tokens of one user (default 10). See [API tokens](#api-tokens). |
| `translation` | The review languages of the spec and the settings of the translator. See [Review a spec](#review-a-spec). |
| `epicPlan.maxStories` | The most stories that the plan of an epic can have. The factory refuses a larger plan. |
| `configWatchSeconds` | The seconds between two reads of `factory.yaml`. When the file changed, the factory applies it as **Reload from file** does. The default is 30. |
| `reports.defaultFrom` | The start of the period of the Reports page when the URL has none. See [Reports page](#reports-page). |
| `settingsHistory` | The number of old versions of `factory.yaml` that a save keeps in `history/`. |
| `pipelineLimits` | The highest values of the pipeline of each repository. See "Limits of factory.yaml" in `docs/PIPELINE.md`. |

Caution: do not write token values or App keys in `factory.yaml` or `compose.yaml`. These files contain only the names of the variables.

### Runner labels

A run uses only a runner that has all labels in `runsOn` of its repository. The labels of a runner are its `labels` and its name.

```yaml
runners:
  - { name: local-docker, type: docker, labels: [mac] }
  - { name: server, type: docker, host: ssh://factory@runner.example.com, labels: [linux, dind, java] }
repositories:
  - { repo: your-name/dataz, app: personal, runsOn: [mac] }          # only local-docker
  - { repo: your-name/big-java, app: personal, runsOn: [java, dind] } # only server
```

- `runsOn` selects the runners. `label` is a different key: the GitHub issue label (`factory`).
- A repository with no `runsOn` matches no runner. Its runs wait with "No runners (labels: none)". They do not fail.
- The key `labels` on a repository is an error. Use `runsOn`. The simulated runner has the name `sim-1`.
- A change of only `runsOn` or the runner `labels` applies at a reload of `factory.yaml` with no restart. A waiting run continues. A new runner or a change of `host`, `slots`, `pull`, or `power` still needs a restart.
- The "Repositories" page shows `runsOn` and the matching runners of each repository. The "Runners" page shows the labels of each runner.

### Runners on demand

A `docker` runner on a cloud VM can have a `power` section. The factory starts the VM when a run needs it and deallocates it after `idleMinutes` with no run.

```yaml
# factory.yaml
runners:
  - type: docker
    host: ssh://runner@<host>
    slots: 2
    power:
      provider: azure-vm
      resourceGroup: ai-factory-runners
      vm: runner-1
      idleMinutes: 15
```

| Field | Meaning |
|---|---|
| `host` | The SSH address of the VM. The factory runs docker over SSH. |
| `power.provider` | `azure-vm`. |
| `power.resourceGroup` | The Azure resource group of the VM. |
| `power.vm` | The name of the VM. |
| `power.idleMinutes` | The minutes with no run before the factory deallocates the VM. The default is 15. |
| `power.pollSeconds` | The seconds between two reads of the VM state during a start or a stop. The default is 2. |
| `power.startMinutes` | The minutes that the VM has to start and run Docker. The default is 5. |
| `power.stopMinutes` | The minutes that the VM has to report `stopped`. After this time the factory logs it, marks the VM as stopped, and the next start reads the real state. The default is 10. |

Steps:

1. Make the SSH folder and the key, and the Azure login key. The public keys go to Terraform.
   ```sh
   mkdir -p ~/.ai-factory/ssh && chmod 700 ~/.ai-factory/ssh
   ssh-keygen -t ed25519 -f ~/.ai-factory/ssh/id_ed25519 -N ""
   chmod 600 ~/.ai-factory/ssh/id_ed25519
   infra/terraform/azure-runners/federation-key.sh   # ~/.ai-factory/azure/federation.key and federation-jwks.json
   ```
2. Make the VMs with Terraform. Use `~/.ai-factory/ssh/id_ed25519.pub` as `ssh_public_key`. See [infra/terraform/azure-runners/README.md](infra/terraform/azure-runners/README.md).
3. Copy the runner entries from `terraform output` to `factory.yaml`.
4. Put the Azure variables from `terraform output` in `mise.local.toml`: `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_CLIENT_ID`, `AZURE_FEDERATION_ISSUER`, and `AZURE_FEDERATION_SUBJECT`. Do not write them in `factory.yaml` or `compose.yaml`. The factory logs in as a managed identity: it signs a short JWT with `federation.key`, and Entra ID trusts it through a federated credential. No secret expires. With a service principal, set `AZURE_CLIENT_ID` and `AZURE_CLIENT_SECRET` instead: the secret has priority.
5. Add the host key of each VM. The VM must run for this command.
   ```sh
   ssh-keyscan -H <host> >> ~/.ai-factory/ssh/known_hosts
   ```
6. Restart the factory: `pnpm restart:factory`, or `pnpm run up` after a change of `compose.yaml`.
7. Test the connection:
   ```sh
   docker compose exec factory docker -H ssh://runner@<host> info
   ```

`compose.yaml` mounts the folder `~/.ai-factory/azure` on `/azure`, read only (`FACTORY_AZURE_DIR`), and sets `AZURE_FEDERATION_KEY_FILE` to `/azure/federation.key`. It mounts the folder `~/.ai-factory/ssh` on `/ssh`, read only. Set `FACTORY_SSH_DIR` to use a different folder. The SSH client of the factory container uses only `/ssh/id_ed25519` and `/ssh/known_hosts`. It refuses a host with an unknown or changed host key. The key is never an environment variable.

## Start

```sh
pnpm run up
```

This command starts PostgreSQL, Temporal, the Temporal UI, the factory, and the MCP server. All ports use `127.0.0.1`.

| Address | Service |
|---|---|
| http://localhost:8080 | Dashboard and API |
| http://localhost:8233 | Temporal UI |
| `127.0.0.1:7233` | Temporal server |
| `127.0.0.1:5432` | PostgreSQL. Set `FACTORY_PG_PORT` to use a different port. |
| `127.0.0.1:8090` | MCP server over HTTP. Set `FACTORY_MCP_PORT` to use a different port. See "MCP server". |

Other commands:

- `pnpm logs`: show the factory log.
- `pnpm restart:factory`: restart the factory. Tasks continue from the last step. An agent run continues in its container, and the factory connects to it again in `reconnectSeconds`.
- `pnpm down`: stop all services. The data stays in Docker volumes.
- `docker compose run --rm --no-deps factory node --import tsx src/check.ts`: the preflight of the factory image. It loads `factory.yaml` and the variables, connects to PostgreSQL and to Temporal, and stops. The exit code 0 means that the image can start with this configuration. A missing token variable is a warning. You can run it next to the running factory.

Caution: `pnpm up` is the pnpm command `update`. Use `pnpm run up`.

The factory container runs as root. The container has the Docker socket of the host, and access to this socket gives root access to the host. Thus a user that is not root would not make the host safer.

### Login with OIDC providers

With no `authProviders` in `factory.yaml`, nobody logs in and each user is an admin. The factory then starts only when the host of `publicUrl` is a loopback address (`localhost`, `127.0.0.1`, `[::1]`). For a server, open the dashboard through an SSH tunnel (`pnpm tunnel:up`), or configure a login. To ask for a login, list one or more providers and set the session key:

```yaml
# factory.yaml
publicUrl: https://factory.example.com # The address that the browser uses
authProviders:
  - id: kc # In the redirect URI. Lowercase letters, digits, and dashes
    name: Company Keycloak
    issuer: https://kc.example.com/realms/factory
    clientId: ai-factory
    clientSecretEnv: KC_CLIENT_SECRET
    rolesClaims: [[realm_access, roles], [resource_access, ai-factory, roles]]
```

- Register the redirect URI `<publicUrl>/api/auth/callback/<id>` in the provider.
- `FACTORY_SESSION_KEY` is required. It encrypts the session cookie. Make it with `openssl rand -hex 32`. If you change it, all users log in again. A session is valid for 12 hours.
- With `flow: code` (the default), the factory reads the settings of each provider at the start. If a provider is down, the factory stops with an error that names it.
- Keycloak: make a confidential client. By default, Keycloak puts the realm roles and the client roles only in the access token. In the client scope `roles`, turn on "Add to ID token" or "Add to userinfo" for the mappers "realm roles" and "client roles".
- Auth0: make a "Regular Web Application" and use RBAC roles. Add a Post Login Action that puts the roles in the ID token: `api.idToken.setCustomClaim('https://ai-factory/roles', event.authorization.roles)`. Then use `rolesClaims: ['https://ai-factory/roles']`.

#### Keycloak in a private network (`flow: id-token`)

If the factory host cannot reach the provider (for example, a Keycloak in a VPN), use `flow: id-token`. Only the browser of the person connects to the provider. The factory checks the ID token with a local copy of the public keys of the provider and makes no request to it.

```yaml
# factory.yaml
authProviders:
  - id: kc
    name: Company Keycloak
    issuer: https://kc.example.com/realms/factory
    clientId: ai-factory
    flow: id-token
    authorizationEndpoint: https://kc.example.com/realms/factory/protocol/openid-connect/auth
    jwksFile: kc-jwks.json # Relative to the folder of factory.yaml
    rolesClaims: [[resource_access, ai-factory, roles]]
```

- `clientSecretEnv` is not permitted for this flow.
- In the Keycloak client, turn on "Implicit flow". "Client authentication" is not necessary. Register the redirect URI `<publicUrl>/api/auth/callback/<id>`.
- The roles must be in the ID token: use the mapper "client roles" with "Add to ID token", or a "User Client Role" mapper in the dedicated scope. The factory does not ask the provider for more data.
- Make the key file on a machine in the VPN: `curl <issuer>/protocol/openid-connect/certs > config/kc-jwks.json`.
- The factory reads the file at the start. A missing or wrong file stops the factory.
- When the provider changes its keys, update the file and restart the factory.

### HTTPS with a domain name on this host

To open the dashboard at the `https://` address in `publicUrl`, use Caddy with its local certificate authority:

1. Install Caddy: `brew install caddy`.
2. Add `127.0.0.1 <host of publicUrl>` to `/etc/hosts`.
3. Make sure that no other application uses ports 80 and 443.
4. Run `pnpm caddy:https:start`. At the first start, macOS asks for your password to trust the Caddy root certificate.

`pnpm caddy:https:stop` stops Caddy. `pnpm caddy:https:status` shows if Caddy runs. The log is in `data/caddy/caddy.log`.

For the dashboard of a factory on a server, see "Dashboard access" in `infra/hetzner-factory/README.md`.

## Use

1. Add the label `factory` to an issue in a repository from `factory.yaml`. The factory takes only an issue of an owner, a member, or a collaborator of the repository (or of a GitHub App), and gives the agent only their comments. With `authors: any` in the repository settings, it takes all authors. See "Who can give a task" in `docs/DECISIONS.md`.
2. The factory polls GitHub each 30 seconds. The task then shows on the board.
3. Open the task to see the live log, the time, and the cost. The page also shows the spec, the task branch, and the PR.
4. Use **Stop** to cancel the current run. Use **Retry** to start the step again from the last checkpoint.

The issue gets one status label:

| Label | Meaning |
|---|---|
| `factory-working` | An agent works, or the task waits for a runner. |
| `factory-needs-you` | The task waits for a person: a spec review, a problem in the spec, an epic decision, or a stopped task. |
| `factory-failed` | A step failed. Use **Retry**. |
| `factory-pr-ready` | The PR is open. |
| `factory-done` | The PR is merged or closed, or the task is cancelled. |

A task goes through these steps:

1. The spec agent writes the spec. The factory checks the Mermaid diagrams.
2. The factory adds a comment with a link to the spec to the issue. You review the spec on the task page. Use 💬 next to a block to comment. **Request changes** sends all open comments to the agent in one run. **Approve** commits the spec to the task branch.
3. The code agent writes the code. Then the factory runs the check of the project, if the pipeline has one.
4. The review agent and the QA agent check the code at the same time. A blocking finding sends the task back to the code step.
5. The factory opens the PR. The PR description has the link to the approved spec, the summary of the code agent, one line for each fix round, the differences from the spec, the evidence of the checks, the review notes, and the commits. A draft PR at the round limit also has the open findings.

### Dashboard pages

The top bar has the pages **Board**, **Runners**, **Repositories**, and **Reports**. The user menu has **Settings** (only for an admin), **API tokens** (only with a login), **Temporal**, **Theme**, and **Sign out**. With no login, the menu has only **Settings**, **Temporal**, and **Theme**. Before the user menu, a **Docs** link opens the documentation (`docsUrl`) in a new tab. The login page has no such link.

- **Board**: "Needs you" at the top shows a card for each task that waits for a person (`spec_review`, `needs_spec_change`, `epic_blocked`, `failed`, `stopped`), with its reason and the next action. A table below shows all other tasks, with filter tabs ("All", "In progress", "Done", "Cancelled"), a search, a repository menu, and pages. The search and the repository menu filter only the table. The URL keeps the tab, the repository, the search, and the page.
- **Task page**: the sidebar shows the status, the actions that the state permits, and the runs by round, the newest first. The main column shows the problems, the PR reviews, the spec or the plan, and the pipeline. A click on a run opens it in the main column with its summary and evidence. **Open log** shows the log over the full window. The URL keeps the open run (`?run=<run ID>`).
- **Repositories**: each repository with its checks: the token or the App key is valid, the token has access or the App is installed, the trigger label exists (for Jira: the Jira check), and `.ai-factory/pipeline.yaml` is correct. A repository with `with` repositories gets one more check. An admin can edit the repositories here. See [Add a repository from the dashboard](#add-a-repository-from-the-dashboard).
- **Theme**: Catppuccin, Nord, or GitHub (the default), each with a light and a dark variant. The button in the top bar changes the color mode. Before the first click, the color mode follows the system.

### Reports page

The **Reports** page shows the flow of the tasks for all repositories or for one repository. It does not count the stories of an epic: the epic is the unit.

- The period has a start and an end. Each one is a date (`2026-11-01`), a time before now (`-14 days`, `-2 months`, `-3w`), or empty for now. "m" is not a unit. With no start, the page uses `reports.defaultFrom` of `factory.yaml`. The URL keeps the repository and the period.
- **Lead time**: from the label on the issue (the time from GitHub) to the merge of the PR, for the PRs that merged in the period. It has two parts: from the label to `pr_ready`, and from `pr_ready` to the merge. A PR that closes with no merge is a separate count.
- **Spec review wait**: from `spec_review` to the next state, for the waits that ended in the period. The page also shows the specs that wait now, with a link to the Board.
- **Spec rework**: the new spec runs of the period by their cause: "Request changes", "Change the spec", a retry after a failed spec run, and the PR review triage. The first spec run, a retry after **Stop**, and the automatic Mermaid fix are not rework.
- The times show the median and the maximum. **Slowest** lists the longest lead times of the period, with a link to each task.
- **Trend**: the median of the two parts of the lead time in buckets of 1 day (a period up to 14 days), 7 days (up to 183 days), or 30 days.
- **Where the time goes**: the sum of the time in each stage (queue, spec, code with review and QA, spec review, blocked, PR review) for the tasks that merged in the period. A task from before the state log has no stages.
- **Cost**: the cost of all runs that started in the period, and the median, the maximum, and the sum of the cost of a merged PR (with the stories of an epic).

### Epics

Add the label `factory` to the issue. The plan agent decides: one story gives a usual task, more stories give an epic. An epic does this:

1. The plan agent splits the issue into stories. You review the plan on the epic page, as a spec. **Approve** starts the epic.
2. The factory creates the branch `<branchPrefix>/epic-<issue>` (`factory/epic-<issue>` by default). Each story is a task with its own spec, code, review, and QA. The stories start when their dependencies are merged. The specs of the stories are approved automatically (`epic.storySpecApproval`).
3. The factory merges each story into the epic branch.
   A story gets no PR of its own: GitHub shows only the epic branch and the final PR. A story with open blocking findings gets a PR to the epic branch and waits for you (`epic.storyPr`).
4. When all stories are merged, the factory opens one PR from the epic branch to the default branch. Its description has the summary of the plan and a table of the stories. Each `with` repository with new commits gets its own final PR. You review and merge it. Use a merge commit: the history keeps the stories, and one revert removes the epic. **Request changes** starts a fix story on the epic branch.

The epic page shows the progress, the cost, and two tabs:

- **Plan**: a graph of story cards. A card shows the state, the cost, and the time of the story. A story that did not start shows why it waits: `after <keys>` (dependencies), `area busy: <areas> (<key>)` (a running story has a common area), or `story limit: <n> running`. Hover on a card to see its dependencies.
- **Timeline**: a row for the epic and a row for each story. A green bar is the work of an agent, a striped bar is a wait for a person, and a gray bar is the queue. A long period with no work is a short striped column with its length.

The task page of a task with more than one run, or with a wait for a person, has a **Timeline** section: the state log and a row for each role with a bar for each run.

On the board, "Needs you" shows each story that waits for you as a separate card. The table groups the stories under their epic. Click the chevron to hide or show them.

If a story ends with no merge, or the default branch has a conflict with the epic branch, the epic waits in **Epic blocked**. Select an action on the epic page:

- **Restart**: the story starts again from the epic branch.
- **Skip**: the story counts as done, and the dependent stories can start.
- **Retry sync**: you fixed the conflict by hand, and the factory runs the sync again.
- **Resolve by agent**: a sync story merges the default branch and resolves the conflict or the failed check.
- **Replan**: the plan agent writes a new plan with your reason. The merged, running, and skipped stories do not change.

See [docs/PIPELINE.md](docs/PIPELINE.md#epics).

If the code agent finds a blocking problem in the spec, the task waits in **Needs spec change**. Select **Change the spec** or **Continue** with an instruction. **Cancel** ends a task in each state that is not final. The branch and the PR stay.

### Review a spec

- The spec has a tab for each version and two views: **Document** (the rendered spec with its diagrams) and **Changes** (the line changes from the previous version). Outside the review, the task page shows only the first lines of the spec and a button that shows the full spec.
- Use 💬 next to a block to comment on it, or write a general comment on the whole spec. A block of a new version that changed has the mark "changed".
- After a revision, each comment has the reply of the agent. Resolve the comment, or add a new comment to the block in the new version.
- The spec header has a switch `EN | <codes>` for the review languages of the repository. In a language mode, the page shows the translated text blocks, agent replies, and questions. `code` and `mermaid` blocks, and the **Changes** view, stay in English. A block with no translation shows English with the mark `EN`. If the translation fails, the page shows English and an error line. The review actions stay available.
- A comment in a language mode is translated to English before you save it. Correct the English text, then save. If the translation fails, select **Save untranslated**: the comment gets the mark "not translated", and the factory tries again at the next **Request changes**.

The review languages are in `factory.yaml`:

```yaml
translation:
  languages: [ru, it]   # Two-letter codes besides English. []: an English review only.
repositories:
  - repo: owner/name
    translation:
      languages: [de]   # Replaces the global list for this repository.
```

The other keys of `translation` (`level`, `glossary`, `maxCostUsd`, `maxSeconds`) are global. A change applies after the reload of the configuration. The spec file in the repository stays in English.

### API tokens

A tool that is not a browser (the MCP server, a script, a remote agent) reads the API with a token. Tokens exist only when the factory has a login (`authProviders`). With no login, the API needs no token.

1. Open the user menu and select **API tokens**.
2. Select **New token**. Give a name, select the repositories, and select the lifetime: 7, 30, 90, or 365 days, or **Never**.
3. Copy the value (`aif_...`). The page shows it only one time.

- A token is read-only: it can only read the tasks of its repositories, also when you are an admin. It cannot change settings or approve a spec.
- A token can see a repository only while your roles still give you access to it.
- **Regenerate** gives a new value and stops the old one at once. You select the lifetime and the repositories again, so you can add a new repository to the token.
- An expired token stays in the list until you delete it. A user can have at most `apiTokens.maxPerUser` tokens (default 10). An admin sees and can delete all tokens.
- A token with no expiry stays valid until you or an admin delete it. To forbid new tokens with no expiry, set `apiTokens.neverExpires: false`. The existing tokens continue to work.
- A change of `FACTORY_SESSION_KEY` stops all tokens.

### MCP server

The MCP server `@kuca.dev/ai-factory-mcp` lets a coding agent (Claude Code, Copilot CLI, Cursor) read the factory. It has three read-only tools: `factory_tasks` (list), `factory_task` (one task, by id, issue key, `owner/repo#42`, or PR URL, with the spec, the runs, and the log), and `factory_status` (queue, runners, repositories, flow). Ask the agent "why did PROJ-123 fail?".

It calls the API of the factory with your token. In the `oidc` mode, make a token on the page "API tokens" of the dashboard (see [API tokens](#api-tokens)). In the `none` mode, the factory does not check the token.

With stdio, the agent starts the server:

```sh
claude mcp add ai-factory --env FACTORY_URL=http://127.0.0.1:8080 --env FACTORY_TOKEN=aif_... -- npx -y @kuca.dev/ai-factory-mcp
```

With HTTP, `pnpm run up` starts the service `mcp` on `127.0.0.1:8090`. It needs the token in each request:

```sh
claude mcp add --transport http ai-factory http://127.0.0.1:8090/mcp --header "Authorization: Bearer aif_..."
```

For remote access, put a reverse proxy with TLS in front of `/mcp`, and set `MCP_ALLOWED_ORIGINS` (a comma list of origins) in `compose.override.yaml`. A request with no `Origin` header (a CLI client) always passes this check. `ai-factory-mcp --help` shows all environment variables. See "MCP server" in `docs/DECISIONS.md` and `SECURITY.md`.

### Settings page

An admin opens **Settings** in the menu to edit `factory.yaml` in the browser. **Check** shows the errors, the changed keys, the keys that need a restart, and the variables that are not set. **Save and apply** shows a diff and asks for a confirmation. If another person saved first, the page tells you and offers to load the new file. **Reload from file** reads the file again. The factory also reads the file each `configWatchSeconds` and applies a changed file, so an edit on the host applies with no restart. These keys apply only after a restart: `runners` (except the labels), `authProviders`, `temporal`, `publicUrl`, and `simulation`. The page then shows "Restart needed" with the keys. A new environment variable also needs a restart of the container (`pnpm run up`). A file with errors is not applied: the old configuration stays, and the log shows the errors. The list of saved copies lets you open an old version and load it into the editor. With no login providers, each user is an admin.

With `FACTORY_CONFIG_READONLY=true` (the Kubernetes chart sets it), the page cannot save: it has a **Copy** button in place of **Save and apply**, and no list of saved copies. **Check** and **Reload from file** still work.

## Configure a repository

A repository can configure its pipeline in `.ai-factory/pipeline.yaml`: the spec approval, the spec path, the limits of the steps, the instructions of the agents, and the project check. A repository with no file uses the default pipeline. The "Repositories" page validates the file.

[docs/PIPELINE.md](docs/PIPELINE.md) gives the default pipeline, all settings with their limits, the settings that you cannot change, and an example.

The skill `ai-factory-setup` writes `.ai-factory/` for a local folder: ask the agent "set up .ai-factory in <path>". It finds the build and check commands, runs them, moves the project rules of other agent tools to `extraInstructions`, and asks you about the trade-offs.

The agent container gets no GitHub token. The factory keeps a Git mirror of each repository in its data volume. It gives the container a `git bundle` and takes the new commits back as a bundle. Then the factory pushes the task branch `<branchPrefix>/<issue>` (`factory/<issue>` by default) itself.

Do not push to the task branch. The factory owns it. If you push to it, the factory does not push, and the task goes to `failed`. **Retry** overwrites the branch and removes your commits. **Cancel** keeps them. The merge commits of **Update branch** on GitHub are an exception: the factory keeps them. To ask for a change, write a comment in the dashboard or a comment on the PR.

The simulated agent, the simulated check, and the simulated PR review read one `sim` block in the issue text. Each line is `key: result` or `key: [result, result, ...]`. `#` starts a comment.

````md
```sim
spec: [questions, ok]
code: [fail, ok]
review: [changes, changes, approve]
check: [fail, ok]
```
````

Each key has an index. The result at the index applies. When the list is shorter, the last result applies again. A key with no line gives the default.

| Key | Results | Index | Default |
|---|---|---|---|
| `plan` | `task`, `epic` (3 stories), `bigplan` (5 stories) | attempt of the plan step − 1 | `task` |
| `spec` | `ok`, `questions`, `mermaid` (a diagram that is not correct), `fail` | attempt of the spec step − 1 | `ok` |
| `code` | `ok`, `fail`, `blocked` (until the spec has R5 or you give an instruction), `needs_repos` (the agent asks for another repository) | attempt of the code step − 1 | `ok` |
| `review` | `approve` (or `ok`), `changes` (a blocking finding) | round | `approve` |
| `qa` | `approve` (or `ok`), `changes` (a blocking finding) | round | `approve` |
| `check` | `ok`, `fail` (the pipeline must have a `check`) | round | `ok` |
| `pr` | `none`, `prreview`, `prspec`, `prreply` | 0 | `none` |
| `merge` | `clean`, `dirty` (the simulated PR has a conflict with its base branch while it is in `pr_ready`) | 0 | `clean` |

An error in the block (unknown key or result, empty list, duplicate key, a line with no `:`, a second block) fails the agent step with the line of the error.

The markers are short forms of the same lines. A marker is `sim:` and lowercase letters. An unknown marker has no effect. Two markers for the same key join: `sim:blocked sim:fail` is `code: [blocked, fail, ok]`. A key of the block replaces the markers for the same key.

| Marker | Same as |
|---|---|
| `sim:fail` | `code: [fail, ok]` |
| `sim:specfail` | `spec: [fail, ok]` |
| `sim:blocked` | `code: blocked` |
| `sim:needsrepos` | `code: [needs_repos, ok]` |
| `sim:review` | `review: [changes, approve]` |
| `sim:loop` | `review: [changes]` (a draft PR at the round limit) |
| `sim:qa` | `qa: [changes, ok]` |
| `sim:questions` | `spec: [questions, ok]` |
| `sim:mermaid` | `spec: [mermaid, ok]` |
| `sim:check` | `check: [fail, ok]` |
| `sim:epic` | `plan: epic` |
| `sim:bigplan` | `plan: bigplan` |
| `sim:prreview`, `sim:prspec`, `sim:prreply` | `pr: prreview`, `pr: prspec`, `pr: prreply` |
| `sim:conflict` | `merge: [dirty]` (the badge "Conflict with main", or with the epic branch for a story) |

The simulated epic plan writes the script of the epic, with no `plan` line, as a `sim` block in the body of each story.

The simulated translator fails for a text that contains `sim:translation-fail`. Do not write `sim:fail-translation`: it contains the marker `sim:fail`.

## Make test issues with `sim:seed`

`apps/factory/sim-scenarios.yaml` is a catalog of test cases for the simulated agent. Each scenario has a name, a title, a description, and a `sim` block. One command makes a GitHub issue for each scenario:

```sh
pnpm sim:seed --repo owner/repo [--label factory-dev] [--dry-run] [scenario...]
```

- With no scenario name, the command uses all scenarios. With names, it uses only these, in the given order.
- `--label` is the label of the issues. The default is `factory-dev`. The label must exist in the repository: the command does not make it.
- `--dry-run` prints the issues and does not call `gh`.
- The command runs `gh issue create` with your account. Install `gh` and run `gh auth login` first. The factory token is not used. A failed creation stops the command; the issues that it made before stay.
- The title is `sim: <title>`. The body is the description and a fenced `sim` block.

| Scenario | Test case |
|---|---|
| `simple` | A task goes to a PR. |
| `epic` | The plan is an epic. |
| `spec-questions` | The spec asks questions, then passes. |
| `review-rework` | The review requests changes one time, then approves. |
| `review-loop` | The review always requests changes: a draft PR. |
| `epic-rework` | An epic with one review rework. |
| `pr-review-code` | A PR review asks for a code change. |
| `pr-review-spec` | A PR review asks for a spec change. |
| `pr-review-reply` | A PR review needs only a reply. |
| `flaky` | The spec, the code, and the check fail one time. The `check` line has an effect only when the pipeline has a project check. |

## Move the factory to another host

The data is in two volumes: `postgres-data` (the databases `factory`, `temporal`, and `temporal_visibility`) and `factory-data` (the run logs and the Git mirrors with the task branches).

1. On the old host, when no run is active:

   ```sh
   pnpm data:export factory-data.tar
   scp factory-data.tar user@server:ai-factory/
   ```

   The command stops the factory, Temporal, and the Temporal UI, and leaves them stopped. Do not start them again: two factories with the same data start the same tasks two times.

2. Copy `config/factory.yaml`, the tokens, and the folder of the project secrets (`~/.ai-factory/secrets`, permissions 700 and 600) to the new host.

3. On the new host, in a clone of the repository:

   ```sh
   pnpm data:import factory-data.tar
   pnpm run up
   ```

   A server with no clone uses the image from GHCR. See `infra/hetzner-factory/README.md`.

   The command stops if the database `factory` or the volume `factory-data` is not empty. The errors `role "factory" already exists` and `current user cannot be dropped` are expected.

## Kubernetes

The Helm chart `charts/ai-factory` installs the factory, the MCP server, Temporal, and PostgreSQL in a cluster. The factory pod has no Docker socket, so the runners are `ssh://` hosts. See [charts/ai-factory/README.md](charts/ai-factory/README.md).

## Develop

```sh
pnpm install
pnpm typecheck
pnpm test            # the Docker tests run only if the agent base image exists
pnpm lint            # Biome: lint and format check (warnings are allowed)
pnpm format          # Biome: write the format to all files
pnpm dev:dashboard   # Vite on http://127.0.0.1:5173 with the API of the running factory
```

A release publishes `@kuca.dev/ai-factory-mcp` to npmjs.com with trusted publishing: the package on npmjs.com has a trusted publisher with this repository and the workflow `release.yml`. The workflow needs no npm token.

## Repository layout

| Path | Content |
|---|---|
| `apps/factory` | The server: HTTP API, Temporal worker, GitHub poller |
| `apps/factory/src/temporal` | The task workflow and its activities |
| `apps/factory/src/agent` | The `Agent` interface, the container agents (Claude Code, Copilot CLI, and OpenCode), and the simulated agent |
| `apps/factory/src/runner` | The `Runner` interface, the Docker runner, and the simulated runner |
| `apps/factory/src/git` | The Git mirrors of the target repositories |
| `apps/factory/src/pipeline` | `pipeline.yaml` validation and the Mermaid check |
| `apps/factory/src/github` | GitHub access and the PR description |
| `apps/dashboard` | The Vue dashboard |
| `apps/mcp` | The MCP server `@kuca.dev/ai-factory-mcp` (stdio and HTTP) |
| `packages/shared` | Task states, the event format, the API types, and the spec blocks |
| `packages/mermaid-check` | The `mermaid-check` command for the agent image and the factory |
| `infra` | The data move and the local HTTPS scripts |
| `infra/hetzner-factory` | The cloud-init of the factory server on Hetzner Cloud |
| `infra/images` | The agent images |
| `charts/ai-factory` | The Helm chart for Kubernetes |
| `docs/ARCHITECTURE.md` | The parts of the factory, the data flows, and the life of a task, with diagrams |
| `docs/PIPELINE.md` | The settings of `.ai-factory/pipeline.yaml` |
| `docs/PROMPTS.md` | The prompt templates of the agents and their variables |
| `docs/DECISIONS.md` | Design decisions and open questions |
| `docs/site` | The documentation site (VitePress) |
| `SECURITY.md` | The security model and the known gaps |

## License

Apache License 2.0. See `LICENSE`.
