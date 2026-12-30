# Configuration

This document tells how to configure AI Factory: the keys of `factory.yaml`, the environment variables, the access to GitHub and Jira, the runners, and the login. To try the factory with the simulated agent first, see [Quick start with the simulated agent](../README.md#quick-start-with-the-simulated-agent) in README.md. To start and use the factory, see [Start](../README.md#start) and [Use](../README.md#use) in README.md.

## Configure

### From the simulated agent to a real agent

The quick start uses the simulated agent. For a real agent, do these steps:

1. Get a model token and set `agent` (`claude-code`, `copilot-cli`, or `opencode`). See steps 4 and 5 in [Make the configuration](#make-the-configuration).
2. Give the factory access to GitHub with a GitHub App or a token, and set `github.write: true`. See [GitHub access: an App or a token](#github-access-an-app-or-a-token).
3. Get the base image `ai-factory-base`: build it with `pnpm images`, or push it to your registry. See step 6 in [Make the configuration](#make-the-configuration).
4. Add a runner with `type: docker` to `runners`, and put its name or a label in `runsOn` of the repository. See [Runner labels](#runner-labels).
5. Add the entry of the repository to `repositories`. See [Add a repository](#add-a-repository).
6. Make the issue label of the repository on GitHub (`label`, default `factory`): `gh label create factory -R <owner>/<repo>`, or **Create label** on the Repositories page. See [Add a repository from the dashboard](#add-a-repository-from-the-dashboard).
7. Add `.ai-factory/` to the repository: **Bootstrap `.ai-factory/`** on the Repositories page, or the skill `ai-factory-setup`. With no `.ai-factory/pipeline.yaml`, the repository uses the default pipeline with no project check. See [Configure a repository](#configure-a-repository) and [PIPELINE.md](PIPELINE.md).

### Make the configuration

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

   An object merges key by key. A list replaces the default list. `defaults` gives the values of each repository, environment, runner, login provider (`authProvider`), and `power` section of a runner. `pipeline` gives the pipeline of all repositories (see [Pipeline layers](PIPELINE.md#pipeline-layers)).

2. The factory uses `gitAuthor` for the commits of the agents.
3. Add the target repositories. See [Add a repository](#add-a-repository).
4. Get the Claude Code token. The command opens a browser and shows a token that starts with `sk-ant-oat`.

   ```sh
   claude setup-token
   ```

5. Set the secret variables in your shell, for example in `mise.local.toml`. Git must not track this file. The minimal file above uses the GitHub App `personal`, so set `FACTORY_APP_ID` (the App ID) and `FACTORY_APP_KEY` (the private key: the PEM file, or the PEM file in base64 on one line):

   ```toml
   [env]
   CLAUDE_CODE_OAUTH_TOKEN = "sk-ant-oat..."
   FACTORY_APP_ID = "123456"
   FACTORY_APP_KEY = "LS0tLS1CRUdJTi..."
   ```

   Set a token variable, for example `MY_REPO_GITHUB_TOKEN`, only for a repository with `tokenEnv` (see [GitHub access](#github-access-an-app-or-a-token)). Only the `claude` command in the agent container gets `CLAUDE_CODE_OAUTH_TOKEN`. The GitHub credentials stay in the factory.

   For Copilot CLI (`agent: copilot-cli`), make a fine-grained personal access token on GitHub: **Settings** > **Developer settings** > **Fine-grained tokens**. Select your account as **Resource owner** and **Public repositories (read-only)**. On the **Account** tab, add only **Copilot Requests**. Set the token in the variable `COPILOT_GITHUB_TOKEN`: it is the default of `copilot.credentialEnv`, and `compose.yaml` passes it to the factory. If you set another variable name in `copilot.copilot-cli.credentialEnv`, add that variable to `compose.override.yaml`. Only the `copilot` command gets the token, as `COPILOT_GITHUB_TOKEN`.

   For OpenCode (`agent: opencode`), set the key variable of your model provider, for example `OPENAI_API_KEY`, and set `opencode.opencode.models` to `provider/model` IDs of that provider (`openai/gpt-6.1-sol`). The compose file passes `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, and `OPENROUTER_API_KEY`. For another variable, add it to `compose.override.yaml` and to `opencode.opencode.credentialEnv`. The `opencode` command gets each variable that is set.

6. Get the base image. All agents use `ai-factory-base` by default: Debian, Git, mise, `mermaid-check`, `unzip`, `nc`, and `lsof`. It has no agent and no language: the installer puts them in each run (see [Tools from the tool cache](#tools-from-the-tool-cache)). `PATH` has `/home/agent/.local/bin`: a command that `prepare` installs there (for example, with `uv tool install`) is available to `check` and to the agent.

   The workflow `Images` builds the images `ai-factory-base` and `ai-factory-web` in GitHub Container Registry of the repository (for example `ghcr.io/<owner>/<repo>/ai-factory-base:1`) when a file in their folders in `infra/images/` changes, for `linux/amd64` and `linux/arm64`. In a fork, the workflow pushes to the registry of the fork. To build the image on your machine (for example, to test a change of the Dockerfile with `pull: never`):

   ```sh
   pnpm images       # ai-factory-base
   pnpm images web   # ai-factory-base and ai-factory-web
   FACTORY_IMAGE_REGISTRY=ghcr.io/you/ai-factory pnpm images   # the name of your registry
   ```

   The default name is `ghcr.io/akuchin/ai-factory/ai-factory-base:1`. With the default `pull: missing`, a runner uses the image of `pnpm images` on its host and does not pull it. For a remote runner, push the image to your registry and set its name in `factory.yaml`: `toolcache.image` gives the image of the installer, `claude.claude-code.image`, `copilot.copilot-cli.image`, and `opencode.opencode.image` give the image of a repository with no `environment`, and `environments.<name>.image` gives the image of a template. A template with `dockerfile` needs no image in a registry (see [An image from a Dockerfile](#an-image-from-a-dockerfile)). If the package is private, the factory needs a registry login (see [Private images](#private-images)).

   For a project with browser tests, use the image `ai-factory-web`. It is `ai-factory-base` with Chromium, and it is approximately two times larger:

   ```yaml
   # factory.yaml
   environments:
     web:
       image: ghcr.io/akuchin/ai-factory/ai-factory-web:1
       tools:
         node: "24"
   ```

   The path of the browser is `/usr/bin/chromium`. This command always adds `--no-sandbox` and `--disable-dev-shm-usage`, which a container needs. `PUPPETEER_EXECUTABLE_PATH` and `CHROME_BIN` contain the path. For Playwright, set it in the configuration of the project: `launchOptions: { executablePath: '/usr/bin/chromium' }`. Use the headless mode: the image has no display.

   A project that needs system packages (for example, libraries for a desktop application), or a tool with its own installer (for example, Rust), writes a `dockerfile` in its environment template. See [An image from a Dockerfile](#an-image-from-a-dockerfile).

   The base image has `unzip`, `xz`, and `poppler-utils` (PDF) to read the attachments of an issue. A runner with `pull: missing` that already has the image must pull it again to get a new tool.

   #### An image with a video tool

   The images of the factory have no `ffmpeg`. For a project whose issues have videos, add it with a `dockerfile` in the environment template:

   ```yaml
   environments:
     video:
       dockerfile: |
         FROM ghcr.io/akuchin/ai-factory/ai-factory-base:1
         USER root
         RUN apt-get update \
          && apt-get install -y --no-install-recommends ffmpeg \
          && rm -rf /var/lib/apt/lists/*
         USER agent
   ```

   A remote runner host needs only Docker. Set `pull: always` on its runner in `factory.yaml`: then each run gets the newest image.

### An image from a Dockerfile

An environment template has exactly one of `image` and `dockerfile`. With `dockerfile`, the factory builds the image on the runner host. You need no registry, no push, and no registry login for this image. The rule:

- `tools`: self-contained tools that mise installs in its own folder (Node.js, Java, uv, Helm, the agent CLI).
- `dockerfile`: system packages, and tools with their own installer (Rust).

A Rust project:

```yaml
environments:
  rust:
    dockerfile: |
      FROM ghcr.io/akuchin/ai-factory/ai-factory-base:1
      USER root
      RUN apt-get update \
       && apt-get install -y --no-install-recommends build-essential pkg-config libssl-dev \
       && rm -rf /var/lib/apt/lists/*
      ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:$PATH
      RUN curl -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path \
            --profile minimal --default-toolchain 1.92.0 -c clippy -c rustfmt \
       && mkdir -p /opt/cargo/registry \
       && chown -R agent:agent /opt/rustup /opt/cargo
      USER agent
    volumes:
      - { name: factory-cache-rust, path: /cache }
      - { name: factory-cargo-registry, path: /opt/cargo/registry }
    env:
      CARGO_TARGET_DIR: /cache/cargo-target
```

What the image must have:

- Start from `ai-factory-base` or `ai-factory-web`.
- End with `USER agent`.

Rules:

- `tools`, `volumes`, `env`, `files`, and `docker` work as with `image`. The agent CLI comes from the tool cache.
- Only a template can have `dockerfile`. The `environment` map of a repository and `.ai-factory/` cannot set it. The name of the template must not start or end with `-`.
- The build has no build context: `COPY` of a file is not possible. `COPY --from=<image>` is possible.
- The build gets no secrets and no code of a repository. Do not write a secret in the text.
- The image name is `ai-factory-env-<template>:<hash of the text>`. A change of the text gives a new build at the next run.
- Each runner host builds its own image, and the factory does not copy it. Two runners can have small differences in the `apt` packages. A project that needs the same image on all runners uses `image`.
- The first run on a host waits for the build. **Check environment** on the **Repositories** page builds the image before the first task, only on the host of the runner that the check uses.
- A build has the limit `imageBuild.maxMinutes`. The build time does not count in `setupMinutes` or in the time limit of a step.
- An image older than `imageBuild.maxAgeDays` is built again with no cache and, unless the runner has `pull: never`, with a new pull of the `FROM` image. If this fails, runs use the old image with a warning, and the factory tries again after 24 hours or after a restart.
- After a build, the factory removes the older images of the same template on that host that no container uses. Two factories on one runner host must not use the same template name: each one removes the images of the other.
- A private `FROM` image uses the registry login of the factory (see [Private images](#private-images)).

### Private images

`ai-factory-base` contains no agent CLI, so it can be public. If your image contains Claude Code or Copilot CLI, keep its package private: their licenses give no permission to share copies. Each Docker runner pulls the image with the docker client of the factory container, also for an `ssh://` host. Thus one login in the factory container is sufficient for all runners.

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
   docker compose exec factory docker pull ghcr.io/<owner>/<repo>/ai-factory-base:1
   ```

The file contains the token in base64, not encrypted. When the token expires, do step 2 again with a new token. On a factory server, the same token can also pull the factory image.

### Tools from the tool cache

The agent CLI and the tools of a project are not in the image. The agent gives its CLI in `tools`, and an environment template can add a list of [mise](https://mise.jdx.dev/registry.html) tools in its `tools`. Before each run, the factory:

1. Starts the installer: a short container of `toolcache.image`. It has the network, the volume `toolcache.volume` of the runner host, and no secrets and no code of the repository. It installs the tools of the environment and the agent CLI (`tools` of the agent in `claude`, `copilot`, or `opencode`) with mise. A tool that the volume already has needs no download.
2. Copies the tools into a new volume of the run. The agent container gets this copy on `/opt/mise`, and `PATH` and the variables of the tools (for example `JAVA_HOME`). The agent does not see the tool cache. The factory removes the volume of the run with its container.

```yaml
# factory.yaml
environments:
  java21:
    image: ghcr.io/akuchin/ai-factory/ai-factory-base:1
    tools:
      java: "zulu-21.54.201.0"     # a mise tool and its version
      gradle: "8.14.3"
      "aqua:helm/helm": "4.3.2"
    volumes:
      - name: factory-cache-gradle
        path: /cache
    env:
      GRADLE_USER_HOME: /cache/gradle   # a plain variable of the agent container
claude:
  claude-code:
    tools:
      "aqua:anthropics/claude-code": "<version>"   # the version of the agent CLI
```

- Write each version in quotes. YAML reads `8.10` as the number 8.1.
- The factory locks a version text (for example `zulu-21`) at its first use: it keeps the exact version, the download addresses, and the checksums in its database. All runs then get the same build until an admin does a **Re-lock**. A changed download stops the run with an error that names the tool. To keep a build apart from other environments that use a shorter version text, write an exact version (for example `zulu-21.54.201.0`). The log of the run shows each installed tool with its exact version and checksum, and the time of the installation.
- The first run with a new version text needs the network of the runner one more time, for the lock.
- `tools` can be on any image. The tools of the run go before the tools of the image in `PATH`.
- Each run of a container agent has the installer, also with no `environment` or with no `tools` in it: the agent CLI comes from it. Thus the runner host needs the network at the first run of each version.
- A translation (`translation.languages`) installs the agent CLI in the same way, on the Docker host of the factory. The time limit of the installation is `translation.maxSeconds`.
- The first run on a runner host downloads the tools (for example about 30 seconds for Claude Code, Java, and Node.js). The next runs only copy them (a few seconds).
- The volume of an environment must not use `/opt/mise`, and no environment can mount the tool cache volume.
- `ai-factory-base` sets no cache paths. Mount the cache volume on `/cache` and set the cache paths in `env`, for example `UV_CACHE_DIR: /cache/uv` or `npm_config_store_dir: /cache/pnpm-store`. Do not mount a volume on a folder that the image does not have, for example `/home/agent/.gradle`: Docker makes this folder for root, and the agent cannot write to it.

#### Replace the removed agent images

The images `agent-base`, `agent-node`, `agent-python`, `agent-java25-gradle`, `agent-rust-tauri`, `agent-rust-gpui`, and `agent-akamai` were legacy and are removed. Nothing builds or updates them. Their packages in a registry continue to work until someone deletes them. Do not use them in a new configuration. Replace each one with `ai-factory-base` and `tools`:

| Removed image | `tools` of the environment | `env` for the cache on `/cache` |
|---|---|---|
| `agent-base` | none | none |
| `agent-node` | `node: "24"`, `pnpm: "12.18.0"`, `"aqua:helm/helm": "4.3.2"`, `shellcheck: "0.11.0"` | `npm_config_store_dir: /cache/pnpm-store` |
| `agent-python` | `uv`, `python` | `UV_CACHE_DIR: /cache/uv`, `UV_LINK_MODE: copy` |
| `agent-java25-gradle` | `java` (a Zulu version). `mongod` is not a tool: use Testcontainers with `docker: true`, or a `dockerfile` | `GRADLE_USER_HOME: /cache/gradle` |
| `agent-rust-tauri`, `agent-rust-gpui`, `agent-akamai` | They need system packages: write a `dockerfile` in the template (see [An image from a Dockerfile](#an-image-from-a-dockerfile)). The old Dockerfiles are in the Git history of `infra/images/` | as in the old Dockerfile |

#### Change an environment for one repository

A repository can add tools and plain variables to its environment template, or change their values. Then a small difference needs no new template. Write `environment` as a map:

```yaml
repositories:
  - repo: example/app
    environment:
      name: java21                # the template from "environments"
      tools:
        java: "zulu-17.60.17.0"   # replaces the version of the template
        node: "24.12.0"           # adds a tool
      env:
        UV_CACHE_DIR: /cache/uv   # adds a plain variable or replaces its value
```

- Only `name`, `tools`, and `env` are permitted. For another image or `dockerfile`, other volumes, `files`, or `docker`, make a new template.
- Each value of `env` is a plain string. A repository cannot add a secret, and it cannot change a variable that the template gets from a secret. Give the secrets in the template (see "Project secrets").
- `tools` on a template with no `tools` starts the installer for this repository.
- The **Repositories** page of the dashboard changes only `name`. It keeps `tools` and `env`. Change them in **Advanced YAML**.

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
    environment: rust-tauri        # a template from "environments", or a map: name, tools, env. No value: the image of the agent
    agent: copilot-cli             # optional: the agent of this repository. No value: "agent" of the factory
    gitAuthor:                     # optional: the Git author of this repository. No value: gitAuthor of the factory
      name: Your Name
      email: you@example.com
    branchPrefix: factory/tools    # the task branches are factory/tools/<issue>. Default: factory
    commitMessage:                 # optional: the "commit message pattern" of the GitHub ruleset. No value: no check
      pattern: '^\s*(?i)((([A-Z0-9]{2,10}-[0-9]{2,10})|TECH|CI)|(\[(TECH|CI)\])|(Merge|Revert)).*'

environments:
  rust-tauri:
    image: ghcr.io/you/rust-tauri:1     # the container image for the agent
    volumes:                            # Docker volumes on the runner host that keep the build caches
      - name: factory-cache-rust-tauri
        path: /cache
      - name: factory-cargo-registry
        path: /usr/local/cargo/registry
    env:                                # the variables of the agent container. A string is a plain value
      CARGO_TARGET_DIR: /cache/cargo-target   # a secret is { secret: name } (see "Project secrets")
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

**Bootstrap `.ai-factory/`** has two modes. "With an agent" is for a saved repository: an agent writes the folder, and the factory tests it (see [Onboarding run](USAGE.md#onboarding-run), and the `onboarding` block in [Other settings](#other-settings-in-factoryyaml)). "Template" opens one PR from the branch `ai-factory/bootstrap` with a start `pipeline.yaml` and `check.sh`. A second click gives the open PR. The factory does not merge the PR, and it refuses when the default branch already has `.ai-factory/pipeline.yaml`. The template `check.sh` fails until you complete it. The repository check stays red until you merge the PR, because a task reads `.ai-factory/` only from the default branch.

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
      # branchField: "Target branch"       # optional: the field that sets the target branch of a task (see A target branch for a task)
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
   - **Permissions**: Contents, Issues, and Pull requests — Read and write. Checks, Actions, and Commit statuses — Read (for the CI failures of a PR round; see `prChecks` in [PIPELINE.md](PIPELINE.md)). **Webhook**: not active.
   - **Where can this GitHub App be installed?**: **Only on this account**. A private App can be installed only on the account that owns it. An organization needs its own App.
2. Install the App on the repository: **Install App** → **Only select repositories**. To add a repository later, select **Configure** on the installation.
3. Add the App to `github.apps` and set its two variables (the App ID and the private key) in your shell, for example in `mise.local.toml`. `compose.yaml` passes `FACTORY_APP_ID` and `FACTORY_APP_KEY` of the App `personal`. For an App with other variable names, add the two variables to the `factory` service in `compose.override.yaml`:

   ```yaml
   services:
     factory:
       environment:
         ORG_APP_ID: ${ORG_APP_ID:-}
         ORG_APP_KEY: ${ORG_APP_KEY:-}
   ```

4. Add the entry to `repositories` with `app: <name>`.
5. Start the factory again with `pnpm run up`. The page "Repositories" shows if the App is installed and has the permissions.

To add a repository with a token:

1. Make a fine-grained GitHub token at **GitHub → Settings → Developer settings → Fine-grained tokens**. The skill `repo-token` fills the form for you and does steps 3 and 4: ask the agent "make a token for <owner/repo>".
   - **Repository access**: select **Only select repositories** and select only this repository.
   - **Permissions** for `github.write: true`: Contents, Pull requests, and Issues — Read and write. Add Checks, Actions, and Commit statuses — Read. With `prChecks: off` in the pipeline, they are not needed.
2. Add the entry to `repositories` in `factory.yaml`. Use a new variable name in `tokenEnv`, for example `MY_REPO_GITHUB_TOKEN`.
3. Set the variable in your shell, for example in `mise.local.toml`.
4. Add the variable to the `factory` service in `compose.override.yaml`. Git ignores this file, and Docker Compose merges it over `compose.yaml`. Make it from `compose.override.example.yaml` the first time. If you do not do this step, the factory container does not get the token.

   ```yaml
   services:
     factory:
       environment:
         MY_REPO_GITHUB_TOKEN: ${MY_REPO_GITHUB_TOKEN:-}
   ```

5. Start the factory again. `pnpm restart:factory` is not sufficient, because it does not read the new variables.

   ```sh
   pnpm run up
   ```

6. Optional: add `.ai-factory/pipeline.yaml` to the repository. See [Configure a repository](#configure-a-repository).

### A target branch for a task

A repository can have more than one long-lived branch that takes work, for example `master`, `de-master`, and `uk-master`. A person writes the branch on the issue, and the task starts from it. The PR goes to it. With no value, the task uses the default branch.

```yaml
github:
  branchLabelPrefix: "base:"          # the label base:<branch> on a GitHub issue sets the branch. This is the default

repositories:
  - repo: your-org/app
    branches: ["master", "*-master"]  # the branches that a task can go to. "*" matches any text, also "/"
    github:
      branchLabelPrefix: "target:"    # optional: the prefix of this repository
    jira:
      site: example
      project: PROJ
      branchField: customfield_10042  # the ID or the name of the Jira field, for example "Target branch"
```

- The default branch is always permitted. With no `branches`, only the default branch is permitted.
- A Jira repository does not use a label prefix. The field can be a select list or a text field.
- The row "Jira" of the Repositories page fails when `branchField` is not a field of the Jira site.
- The main repository of a task, and the epic of a task with a target branch, use the target branch. A `with` repository uses its own branch (see [A task in more than one repository](#a-task-in-more-than-one-repository)). `.ai-factory/` always comes from the default branch.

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
      - your-org/edge-lib@develop    # the branch of the repository. Default: its default branch
      - repo: your-org/edge-sandboxes
        path: edge-sandboxes            # optional: the folder in /work/repo. Default: the repository name
        tokenEnv: SANDBOXES_GITHUB_TOKEN         # optional: app or tokenEnv. Default: the access of the main repository
        description: Sandboxes for tests         # optional: tells the spec agent what it is for. Default: the GitHub description
        always: true                             # optional: each run gets it, also with pipeline.withSelection: spec
        branch: develop                          # optional: the same as your-org/edge-sandboxes@develop
```

- A `with` repository with a branch (`owner/name@branch` or `branch:`): the task branch starts from this branch, **Update branch** and the sync merge it, and the PR of this repository goes to it. In an epic, the epic branch starts from it, and the final PR goes to it. A branch has letters, digits, `.`, `_`, `/`, and `-`, and no `..`. The label and the Jira field of the task do not change it. If the branch does not exist, the run stops with an error, and the row of the repository on the Repositories page fails.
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
    image: ghcr.io/you/akamai-tools:1
    files:
      - secret: akamai-edgerc
        path: /home/agent/.edgerc        # the path in the agent container
    env:
      AKAMAI_DEBUG_CLIENT: { secret: akamai-debug-client }   # the variable in the agent container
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

- In `env`, a string is a plain value: each step gets it, and `docker inspect` shows it. Only `{ secret: name }` is a secret. The factory refuses a string that is the name of a secret, for example the old form `AKAMAI_DEBUG_CLIENT: akamai-debug-client`.
- A step gets only the secrets in its list, and only if the template grants them. The spec step gets no secrets.
- The prepare script and the agent get the secrets. The check of the factory does not get them.
- The repository checks show a failed check "Secrets" when the variable of a secret is not set or its file cannot be read. The check never reads the value.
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
  code:
    mcp: [figma]                          # the code step gets only this server
```

1. Add each token as a project secret (see [Project secrets](#project-secrets)), and refer to it with `${secret:<name>}` in `env` or `headers`. Do not write a token in `factory.yaml`.
2. Add the servers to `mcpServers` and their names to `mcp` of each repository that needs them.
3. Optional: in `.ai-factory/pipeline.yaml`, set `steps.<step>.mcp` to give a step fewer servers. A repository cannot add a server. See [mcp](PIPELINE.md#mcp).
4. A stdio server runs in the agent container: the image must have its command (`npx`, `uvx`).

- A step of each role gets all servers of its repository, also `spec`, `plan`, and `triage`. `tools` is optional: with a list, the agent can use only these tools; with no list, it can use all tools of the server. A skipped server gives a warning in the run log.
- Claude Code, Copilot CLI, and OpenCode get exactly these servers. They ignore the MCP files of the repository (`.mcp.json`, `.github/mcp.json`, `opencode.json`).
- The factory reads the servers at the start of each step. A change of `factory.yaml` applies from the next step, with no restart.
- The agent gets the token values in the variables `FACTORY_MCP_<NAME>` and can read them. `<NAME>` is the name of the secret in uppercase, with `_` in place of each `-`: the secret `figma-token` gives `FACTORY_MCP_FIGMA_TOKEN`. The answers of a server are untrusted text. Give each server a read-only token and a `tools` list when you can: the steps before the spec approval also get the server. See [SECURITY.md](../SECURITY.md).

Before you update from a version with the key `readOnly` in `mcpServers`:

1. For each server that had no `readOnly: true`, check the permissions of its token and its `tools`: the spec, plan, and triage steps now get this server.
2. If a step must not get a server, set `steps.<step>.mcp`.
3. Delete `readOnly` from each server. With it, the factory does not load the file.

### Agents by name

`claude`, `copilot`, and `opencode` are maps from an agent name to its settings (`models`, `credentialEnv`, `image`, `tools`). The section gives the type of the agent. The built-in agents are `claude.claude-code`, `copilot.copilot-cli`, and `opencode.opencode`. A name is used once in all three sections. `simulated` is reserved. A name uses lowercase letters, digits, and dashes.

A new agent copies `models`, `image`, and `tools` of the built-in agent of its section. It never copies `credentialEnv`: set it. A repository selects an agent with `agent`. With the example, each task of `team/app` runs with `TEAM_CLAUDE_TOKEN`, and the factory does not use its own `CLAUDE_CODE_OAUTH_TOKEN` for it:

```yaml
claude:
  team-claude:
    credentialEnv:
      - { env: TEAM_CLAUDE_TOKEN, as: CLAUDE_CODE_OAUTH_TOKEN }

repositories:
  - repo: team/app
    agent: team-claude
```

- An item of `credentialEnv` is a variable name, or `{ env, as }`. The factory reads `env` and gives it to the agent container as `as`. A name `X` means `{ env: X, as: X }`. For Copilot CLI, a name means `as: COPILOT_GITHUB_TOKEN`.
- The accepted `as` values: Claude Code: `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`. Copilot CLI: `COPILOT_GITHUB_TOKEN`. OpenCode: a name that ends with `_API_KEY`.
- Claude Code and Copilot CLI get the first item with a set `env`. OpenCode gets each item with a set `env`. With none set, the run fails with "Set one of these environment variables for team-claude: TEAM_CLAUDE_TOKEN."
- `agent` (top level), `repositories[].agent`, and the `agent` of a step in the `pipeline` layers accept `simulated` or the name of a configured agent.
- A new variable must also reach the factory container: add it to `compose.override.yaml`, or to `factory.existingSecret` of the Helm chart.
- The old form (`claude: { models, credentialEnv, ... }`, with the settings directly in the section) stops the start with the message "move the settings to `claude.claude-code`". Move the settings once. The same applies to `copilot.copilot-cli` and `opencode.opencode`.
- A reload of `factory.yaml` adds and removes agents. A step with a removed agent fails with a message that names the agent.
- A `.ai-factory/pipeline.yaml` of a project can name only the agents that `factory.yaml` gives to its repository: `agent` of the repository (else the top-level `agent`) and the agents of the `pipeline` layers.
- The translation of a task uses the agent of the task repository.

## Other settings in `factory.yaml`

`apps/factory/factory.defaults.yaml` tells about each key and gives its default value.

| Setting | Meaning |
|---|---|
| `docsUrl` | The address of the documentation. The dashboard header shows a "Docs" link to it, before the user menu. An `http://` or `https://` URL. The default is `https://ai-factory.kuca.dev/docs/`. `null` hides the link. A change shows after a reload of the page, with no restart. |
| `pollIntervalSeconds` | The seconds between two reads of the trackers (GitHub issues and Jira). The default is 30. The lowest value is 5. |
| `checkIntervalSeconds` | The seconds between two checks of the repositories on the "Repositories" page. The default is 300. The lowest value is 30. |
| `agent` | `simulated`, or the name of an agent of `claude`, `copilot`, or `opencode` (built in: `claude-code`, `copilot-cli`, `opencode`). The simulated agent needs no tokens and no containers. `agent` of a repository replaces it for that repository. See [Agents by name](#agents-by-name). |
| `claude.claude-code.models` | The model of each model level (`x-strong`, `strong`, `base`, `light`) for Claude Code. The defaults are `fable`, `opus`, `sonnet`, and `haiku`. See [Model levels](PIPELINE.md#model-levels). |
| `image` of an agent (for example `claude.claude-code.image`) | The image of the agent for a repository with no `environment`. The default is `ghcr.io/akuchin/ai-factory/ai-factory-base:1`. See step 6 in [Make the configuration](#make-the-configuration). |
| `tools` of an agent (for example `claude.claude-code.tools`) | The mise tool of the agent CLI and its version. The installer adds it to each run and each translation of the agent. See [Tools from the tool cache](#tools-from-the-tool-cache). |
| `toolcache` | `image`: the image of the installer, with mise (default `ghcr.io/akuchin/ai-factory/ai-factory-base:1`). `volume`: the Docker volume of the installed tools on each runner host (default `factory-toolcache`). See [Tools from the tool cache](#tools-from-the-tool-cache). |
| `claude.claude-code.credentialEnv` | The variables with the Claude credentials. The factory gives the first variable that is set to the agent container. An item is a name or `{ env, as }`: see [Agents by name](#agents-by-name). |
| `copilot.copilot-cli.models` | The model of each model level for Copilot CLI: a Copilot model ID. The defaults are `claude-opus-5.5` (`x-strong` and `strong`), `claude-sonnet-5.5`, and `claude-haiku-5.5`. |
| `copilot.copilot-cli.credentialEnv` | The names of the variables with the Copilot token. The default is `COPILOT_GITHUB_TOKEN`, and `compose.yaml` passes it. The container gets the value as `COPILOT_GITHUB_TOKEN`. |
| `opencode.opencode.models` | The model of each model level for OpenCode: a `provider/model` ID. The defaults are `anthropic/claude-fable-5-2` (`x-strong`), `anthropic/claude-opus-5-5` (`strong`), `anthropic/claude-sonnet-5-5` (`base`), and `anthropic/claude-haiku-5-5` (`light`). |
| `opencode.opencode.credentialEnv` | The names of the variables with the provider keys. The defaults are `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, and `OPENROUTER_API_KEY`. The container gets each variable that is set, with its own name. |
| `github.write` | `false`: the factory only reads GitHub, and the task branch stays in the factory. `true`: the factory pushes the branch, opens the PR, and sets the labels and comments. |
| `github.apps` | GitHub Apps by name: `appIdEnv` and `privateKeyEnv`. A repository selects one with `app`. See [GitHub access](#github-access-an-app-or-a-token). |
| `runners` | Each runner needs `name` (lowercase letters, digits, and dashes) and `type`. `type: simulated` is the simulated runner: the default list has one, `sim-1`. `type: docker` has `host: local` (the default) or `host: ssh://user@host`. `slots` is the number of parallel runs (default 3). `pull` is `missing` (the default: pull an image only if the host does not have it), `always` (get the newest image at each start), or `never` (use only the images on the host, for example of `pnpm images`). `labels` is a list of texts: see [Runner labels](#runner-labels). A `docker` runner can have `power`: see [Runners on demand](#runners-on-demand). `commandSeconds` (default 300) is the time limit of a short `docker` command (copy, inspect, remove, health check). After it, the factory stops the command and shows an error. The agent run and the check have no such limit. The start of a container and the image pull have the setup limit. Example: `commandSeconds: 600` on a runner with a slow SSH link. `setupMinutes` (default 10, a number above 0, 60 or less) is the time limit of the setup of a workspace. It does not count the build of an image from a `dockerfile`. It starts when the run has a slot and ends when the repository is ready, before the prepare script. It contains the lock and the installation of the tools, the Docker daemon of the run, the start of the container, the copy of the input, and the setup of the repository. Example: `setupMinutes: 20` on a runner that pulls large images. A change of these settings needs a restart. |
| `repositories[].authors` | `trusted` (default): the factory takes issues and comments only from an owner, a member, a collaborator, or a Bot, and reviews only from an owner, a member, or a collaborator. `any`: from all authors. Use `any` in a private repository where the members have a private organization membership: a GitHub App cannot see it. On a public repository `any` is a risk, and the factory logs a warning. |
| `repositories[].runsOn` | The runner labels of the repository: see [Runner labels](#runner-labels). |
| `admins`, `repositories[].access` | The roles of the users with a login: see [Roles and access](#roles-and-access). |
| `repositories[].pipeline` | The pipeline of one repository, over `pipeline` of the factory. See [Pipeline layers](PIPELINE.md#pipeline-layers). |
| `mcpServers`, `repositories[].mcp` | The MCP servers of the agents and the servers of each repository: see [MCP servers for agents](#mcp-servers-for-agents). |
| `reconnectSeconds` | The seconds after a start of the factory in which a step connects again to the agent run that the restart kept. After this time the factory removes the containers that no step took. The default is 120. |
| `apiTokens` | `dayChoices`: the lifetimes in days of a new API token (default `[7, 30, 90, 365]`). `neverExpires`: `true` (default) permits a token with no expiry. `maxPerUser`: the most tokens of one user (default 10). See [API tokens](USAGE.md#api-tokens) in USAGE.md. |
| `translation` | The review languages of the spec and the settings of the translator. See [Review languages](#review-languages). |
| `onboarding` | The [onboarding run](USAGE.md#onboarding-run). `model`: the model level (default `strong`). `maxRounds`: the number of agent runs, 1 to 5 (default 3). `maxMinutes` (default 60) and `maxCostUsd` (default 5): the limits of one agent run. A run keeps the values from its start. Example: `onboarding: { maxRounds: 2, maxCostUsd: 3 }`. |
| `epicPlan.maxStories` | The most stories that the plan of an epic can have. The factory refuses a larger plan. The default is 30. |
| `imageBuild` | The builds of the images of the templates with `dockerfile` (see [An image from a Dockerfile](#an-image-from-a-dockerfile)). `maxMinutes` (default 30, a number above 0, 120 or less) is the time limit of one build. `maxAgeDays` (default 30, a whole number, 1 or more) is the age at which the factory builds an image again. A reload applies them. Example: `imageBuild: { maxMinutes: 60 }`. |
| `runnerDisk` | The disk space of the runner hosts: when the factory removes old images and caches, and when a host gets no new runs. See [Disk space of the runners](#disk-space-of-the-runners). |
| `issueAttachments` | The limits of the attachments of an issue that the factory downloads for the agent: `maxCount` (10, the attachments of one run), `maxFileMb` (25, the size of one file), `maxTotalMb` (50, the size of all files), and `maxSeconds` (120, the time for all downloads of one run; `setupMinutes` of the runner contains this time). `maxCount: 0` turns off the download. The factory keeps the files of a run in memory (approximately two times their size) until it copies them to the container. When many runs start at the same time, increase the memory limit of the factory, or make `maxTotalMb` smaller. The download needs no new permission of the token or the App. It replaces `issueImages`, which now gives an error. Example: `issueAttachments: { maxCount: 20 }`. See [Attachments of an issue](USAGE.md#attachments-of-an-issue). |
| `screenshots` | The screenshots of a UI change that the code and QA steps make: `maxCount` (10, the screenshots of one run), `maxFileMb` (5, the size of one file, 10 or less), and `keepDays` (30, the days after the end of a task or of its epic until the factory deletes its own copies). `maxCount: 0` turns off the feature. Example: `screenshots: { maxCount: 4 }`. See [Screenshots](USAGE.md#screenshots). |
| `ciFailureContext` | The size limits of the failed CI checks that a PR round gives to the agent: `summaryChars` (3000), `annotations` (20), `annotationChars` (500), `logLines` (60), `logChars` (6000), `totalChars` (20000). The factory cuts a longer part and writes a mark. Example: `ciFailureContext: { logLines: 100 }`. See [CI failures in a PR round](PIPELINE.md#ci-failures-in-a-pr-round). |
| `configWatchSeconds` | The seconds between two reads of `factory.yaml`. When the file changed, the factory applies it as **Reload from file** does. The default is 30. |
| `reports.defaultFrom` | The start of the period of the Reports page when the URL has none. The default is `-30 days`. See [Reports page](USAGE.md#reports-page) in USAGE.md. |
| `settingsHistory` | The number of old versions of `factory.yaml` that a save keeps in `history/`. The default is 20. |
| `simulation.stepSeconds` | The average time of one step of the simulated agent, in seconds. The default is 12. A change needs a restart. See [SIMULATION.md](SIMULATION.md). |
| `storage` | The object store of the task branches, the logs of finished runs, and the screenshots: `type` `file` (the default), `azure-blob`, or `s3`. A change needs a restart. See [Object store](#object-store). |
| `runLogs` | The old setting of the store of the run logs. See [Change from `runLogs`](#change-from-runlogs). |
| `temporal` | The connection to Temporal: `namespace` (default `default`), `taskQueue` (default `factory`), and `uiUrl`, the address of the Temporal UI for the links of the dashboard (default `http://localhost:8233`). A change needs a restart. |
| `pipelineLimits`, `repositories[].pipelineLimits` | The highest values of the pipeline of each repository, and of one repository. See [Limits of factory.yaml](PIPELINE.md#limits-of-factoryyaml). |

Caution: do not write token values or App keys in `factory.yaml` or `compose.yaml`. These files contain only the names of the variables.

### Object store

The factory keeps the task branches, the logs of finished runs, and the screenshots in the object store. By default, the object store is the data volume. When the volume is lost, this data is lost. With an Azure Blob container or an S3 bucket, it stays. A change of `storage` needs a restart.

| `storage.type` | Place |
|---|---|
| `file` | The data volume (the default): `branches/`, `runs/`, and `screenshots/`. |
| `azure-blob` | An Azure Blob container. |
| `s3` | An S3 bucket, or a bucket of an S3-compatible server. |

While a run is active, its log is in the database. After the end of the run, the factory puts the log as one file in the object store and deletes it from the database. A run does not wait for this upload. When an upload fails 3 times, the log stays in the database, the log of the factory tells the reason, and the factory tries again each 5 minutes and at each start.

After each change of a task branch, the factory puts the new commits as one file (`branches/<owner>/<name>/<branch>/<commit>.bundle`) in the store and writes the commit in the database. The Git mirrors in the data volume are a cache: the factory makes them again from the store and GitHub.

At each start, the factory writes, reads, lists, and deletes a small test object under `startup-check/`. When this fails, the factory does not start, and its log tells the reason.

#### Azure Blob

```yaml
# factory.yaml
storage:
  type: azure-blob
  azureBlob:
    account: examplefactory   # the storage account
    container: factory        # the factory does not make it
```

- The factory logs in with `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, and `AZURE_CLIENT_SECRET` (or the `AZURE_FEDERATION_*` variables), as for the [Azure VM runners](#runners-on-demand). It does not need `AZURE_SUBSCRIPTION_ID`.
- Give the identity the role "Storage Blob Data Contributor" on the container only.
- [infra/terraform/azure](../infra/terraform/azure/README.md) with `create_object_store = true` makes the account, the container, this role, and a lifecycle rule for the run logs only.
- For Azurite, set `endpoint` (for example `http://localhost:10000/examplefactory`) and the variable `FACTORY_AZURE_STORAGE_KEY` with the account key. The factory uses the key only when `endpoint` is set. Do not write the key in `factory.yaml`.

#### S3

```yaml
# factory.yaml
storage:
  type: s3
  s3:
    bucket: example-factory   # the factory does not make it
    region: eu-central-1
    prefix: factory/          # optional, it ends with /
```

For an S3-compatible server, also set `endpoint` and, if the server needs it, `forcePathStyle`:

```yaml
storage:
  type: s3
  s3:
    bucket: example-factory
    region: us-east-1
    endpoint: http://localhost:8333
    forcePathStyle: true
```

- The factory uses the default login chain of the AWS SDK: the `AWS_*` variables, or the role of the host.
- Give the identity `s3:GetObject`, `s3:PutObject`, and `s3:DeleteObject` on `<bucket>/<prefix>*`, and `s3:ListBucket` on the bucket with no condition on the prefix. Without `s3:ListBucket`, S3 gives "access denied" for a missing object, and the factory does not start.
- [infra/terraform/aws](../infra/terraform/aws/README.md) with `create_object_store = true` makes the bucket, this access, and a lifecycle rule that deletes only old run logs.

#### Change from `runLogs`

`runLogs.store: azure-blob` is the old setting. It continues to work: it means `storage.type: azure-blob` with the same account and container. To change it, replace `runLogs` with `storage`, with the same `account` and `container`. `runLogs.store: azure-blob` together with `storage` is an error.

**If you used `runLogs`, change your lifecycle rule.** A rule for all blobs of the container must apply only to `runs/`: the container also has the task branches, and such a rule deletes them.

#### First start with a cloud store

The first start uploads the task branches, the finished logs, and the screenshots of the data volume, and deletes a local file only after its upload. A finished log whose upload failed stays readable in the dashboard. The dashboard answers after this step, thus this start can take longer. In Kubernetes, the startup probe can start the pod again, and the upload continues.

#### Task branches of an earlier version or of another store

- At its start, the factory saves each task branch of the Git mirrors that has no saved copy, of all tasks that can continue. When the store does not accept a file, the factory does not start. When a branch is not in the mirror, the log names the task, and the start continues.
- A change from `file` to a cloud store moves the saved branches at the next start. Keep the data volume until this start.
- A move from one cloud store to another, or from a cloud store to `file`, is a copy of the files that a person makes. Keep the same keys.

#### Old data and lifecycle rules

- The factory deletes the screenshots as `screenshots.keepDays` tells. It never deletes a run log. For the logs, use a lifecycle rule of the storage account or of the bucket, for example: move to the cool tier after 30 days and delete after 365 days.
- Apply the rule only to `runs/`: in Azure, the prefix `<container>/runs/`; in S3, the prefix `<prefix>runs/`. Do not use a rule for the full container or bucket: it deletes the branches of open tasks.
- The logs from before `storage` have no `runs/` prefix, thus this rule does not apply to them. Their names start with a digit: a second rule with the prefixes `<container>/1` to `<container>/9` applies only to them.

#### Move to a different store

A move from one cloud store to a different one is a copy with the tools of the cloud: the keys are the same. Before a move from an old `runLogs` container to `type: file`, put the old logs (`<task>/<run>.jsonl`) in `runs/`.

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
- A change of only `runsOn` or the runner `labels` applies at a reload of `factory.yaml` with no restart (see [Apply a configuration change](#apply-a-configuration-change)). A waiting run continues. A new runner or a change of `host`, `slots`, `pull`, or `power` still needs a restart.
- The "Repositories" page shows `runsOn` and the matching runners of each repository. The "Runners" page shows the labels of each runner.

### Disk space of the runners

The factory removes old images and caches from the Docker host of each `docker` runner. No setting is necessary. The defaults are:

```yaml
runnerDisk:
  cleanBelowPercent: 15   # less free space than this: remove caches
  stopBelowPercent: 5     # still less than this after the removal: no new runs on this host. 0 turns this limit off
  tidyHours: 24           # the hours between two regular removals
  buildCacheDays: 7       # the regular removal deletes build cache that was not used for this time
```

- **The regular removal** starts when the host has no run, and new runs wait until it ends. It removes the containers and volumes of runs that ended, the images of removed or changed templates, the old versions of the images in `factory.yaml`, and the old build cache.
- **Before a run**, the factory reads the free space in a short container of `toolcache.image`. Below `cleanBelowPercent`, it removes the build cache, then the tool cache (`toolcache.volume`), then the volumes of `environments`, until there is sufficient space. Docker keeps a volume that a container uses. The next runs fill the caches again, so they are slower. Above `stopBelowPercent`, the factory removes the caches at most one time in 24 hours.
- **Below `stopBelowPercent`**, the host gets no new runs. A run uses another runner with the correct labels, or it waits with "Low disk space on <runner>". The factory tries again each minute.
- **A runner on demand** does not wait with a full disk. When no other run uses the VM and the removal did not help, the factory stops the VM. The waiting run ends with an infrastructure error, which the factory tries again two times (see [USAGE.md](USAGE.md)). Then the task goes to **Failed**. Make the disk larger, then click **Retry**.

Caution: use the volumes of `environments` only for caches. The factory also removes each volume with a name that starts with `factory-cache-`.

On a `local` host, other programs can use the same Docker. There, the factory removes only the images `ai-factory-env-*`, the old untagged versions of `ai-factory-*` images, and its volumes. It does not remove the build cache: use `docker builder prune` for this. On an `ssh://` host, it removes all unused build cache and all untagged images, so do not use this host for other work.

A reload applies a change of `runnerDisk`.

### Runners on demand

A `docker` runner on a cloud VM can have a `power` section. The factory starts the VM when a run needs it and stops it after `idleMinutes` with no run. The VM is an Azure VM (`azure-vm`) or an Amazon EC2 instance (`aws-ec2`).

```yaml
# factory.yaml
runners:
  - name: azure-runner-1
    type: docker
    host: ssh://runner@<host>
    slots: 2
    power:
      provider: azure-vm
      resourceGroup: ai-factory-runners
      vm: runner-1
      idleMinutes: 15
  - name: aws-runner-1
    type: docker
    host: ssh://runner@<host>
    slots: 2
    power:
      provider: aws-ec2
      region: eu-central-1
      instanceId: i-0123456789abcdef0
```

| Field | Meaning |
|---|---|
| `name` | The name of the runner. Each runner needs a name. |
| `host` | The SSH address of the VM. The factory runs docker over SSH. |
| `power.provider` | `azure-vm` or `aws-ec2`. |
| `power.resourceGroup` | Only `azure-vm`. The Azure resource group of the VM. |
| `power.vm` | Only `azure-vm`. The name of the VM. |
| `power.region` | Only `aws-ec2`. The AWS region of the instance, for example `eu-central-1`. |
| `power.instanceId` | Only `aws-ec2`. The ID of the instance (`i-...`), not its name. |
| `power.idleMinutes` | The minutes with no run before the factory stops the VM (Azure: deallocates it). The default is 15. |
| `power.pollSeconds` | The seconds between two reads of the VM state during a start or a stop. The default is 2. |
| `power.startMinutes` | The minutes that the VM has to start and run Docker. The default is 5. |
| `power.stopMinutes` | The minutes that the VM has to report `stopped`. After this time the factory logs it, marks the VM as stopped, and the next start reads the real state. The default is 10. |

Steps for Azure (for AWS, see [Runners on AWS](#runners-on-aws)):

1. Make the SSH folder and the key, and the Azure login key. The public keys go to Terraform.
   ```sh
   mkdir -p ~/.ai-factory/ssh && chmod 700 ~/.ai-factory/ssh
   ssh-keygen -t ed25519 -f ~/.ai-factory/ssh/id_ed25519 -N ""
   chmod 600 ~/.ai-factory/ssh/id_ed25519
   infra/terraform/azure/federation-key.sh   # ~/.ai-factory/azure/federation.key and federation-jwks.json
   ```
2. Make the VMs with Terraform. Use `~/.ai-factory/ssh/id_ed25519.pub` as `ssh_public_key`. See [infra/terraform/azure/README.md](../infra/terraform/azure/README.md).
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

#### Runners on AWS

1. Make the SSH folder and the key, as in step 1 for Azure. AWS needs no `federation-key.sh`.
2. Make the VMs with Terraform. Use `~/.ai-factory/ssh/id_ed25519.pub` as `ssh_public_key`. See [infra/terraform/aws/README.md](../infra/terraform/aws/README.md).
3. Copy the runner entries from `terraform output -raw factory_runners_yaml` to `factory.yaml`.
4. Make an access key for the IAM user of Terraform. Put `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` in the same local file as in step 4 for Azure. Do not write them in `factory.yaml` or `compose.yaml`. For a temporary login, also set `AWS_SESSION_TOKEN`: the factory cannot start or stop the VMs after it expires. With no variables, the factory uses the default login chain of the AWS SDK, for example the role of its own EC2 instance.
5. Do steps 5 to 7 for Azure: the host key, the restart (`pnpm run up`), and the test.

The login needs `ec2:DescribeInstances`, and `ec2:StartInstances` and `ec2:StopInstances` on the instances. When the login is wrong, the factory starts, but the log shows the AWS error and a run on this runner fails with it.

For an instance that you made yourself: use an Elastic IP or a private name in `host`, because the public IP of an instance changes at each start. The instance needs an EBS root disk: AWS cannot stop an instance with an instance store root disk.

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

### Roles and access

With a login, the roles of a user come from `rolesClaims` of the provider. `admins` and `access` of each repository give rights to these roles. Each value is one role name or a list of role names.

```yaml
# factory.yaml
admins: factory-admins
repositories:
  - repo: your-name/your-repo
    app: personal
    access:
      viewers: [developers]      # can see the tasks of this repository
      approvers: [team-leads]    # can also approve and control the tasks
```

| Role | What the user can do |
|---|---|
| Viewer (`access.viewers`) | See the tasks, the live log, the spec, and the reports of the repository. Write and resolve spec comments, delete own comments, and answer the spec questions. |
| Approver (`access.approvers`) | All that a viewer can do. Also approve a spec or a plan, request changes, decide on an epic, stop, retry, or cancel a task, resolve a conflict or a problem, and delete any spec comment. |
| Admin (`admins`) | All rights on all repositories. Also the Settings page, the changes on the Repositories page (add, edit, remove, bootstrap, recheck), and the API tokens of all users. |

- The default of `admins`, `access.viewers`, and `access.approvers` is an empty list.
- A user with no role of a repository does not see the repository and its tasks.
- With no `authProviders`, nobody logs in and each user is an admin. Then `admins` and `access` have no effect.
- An API token can only view, and only its repositories. See [API tokens](USAGE.md#api-tokens) in USAGE.md.

### Review languages

The spec review can show the spec in more languages (see [Review a spec](USAGE.md#review-a-spec) in USAGE.md). The review languages are in `factory.yaml`. The default is `translation.languages: []`: an English review only, with no translator. To add review languages, set their codes:

```yaml
translation:
  languages: [ru, it]   # Two-letter codes besides English. []: an English review only.
repositories:
  - repo: owner/name
    translation:
      languages: [de]   # Replaces the global list for this repository.
```

The other keys of `translation` (`level`, `glossary`, `maxCostUsd`, `maxSeconds`) are global. A change applies after the reload of the configuration. The spec file in the repository stays in English.

### Email notifications

The factory can send an email when a task needs a person: a question in the spec, a spec or a PR that waits for review, a failed task, a spec problem, blocking findings, or a blocked epic. A user chooses the repositories and the address in the profile (the API `/api/profile`). With no `notifications.email` block, no email goes.

```yaml
notifications:
  email:
    from: ai-factory@example.com   # The sender address.
    smtp:
      host: smtp.example.com
      port: 587                    # The default is 587.
      secure: false                # true: TLS from the start (usually port 465). The default is false.
      userEnv: FACTORY_SMTP_USER           # The NAME of the variable with the SMTP user.
      passwordEnv: FACTORY_SMTP_PASSWORD   # The NAME of the variable with the SMTP password.
```

- Set `userEnv` and `passwordEnv` together, or none of them (a server with no login).
- `compose.yaml` passes `FACTORY_SMTP_USER` and `FACTORY_SMTP_PASSWORD` to the factory. In the Kubernetes install, add them as keys of `factory.existingSecret`. For other names, add the variables in `compose.override.yaml`.
- The factory reads the variables at each send, and `notifications` applies after the reload of the configuration, with no restart.
- The factory sends an email only to a user who can still view the repository. It does not check the email address of a user.
- A failed send goes to the log of the factory. The factory does not send it again.

### Apply a configuration change

You can edit `factory.yaml` on the host or on the Settings page of the dashboard (see [Settings page](USAGE.md#settings-page) in USAGE.md). The factory reads the file each `configWatchSeconds` and applies a changed file, so an edit on the host applies with no restart. These keys apply only after a restart: `runners` (except the labels), `authProviders`, `temporal`, `publicUrl`, and `simulation`. The Settings page then shows "Restart needed" with the keys. A new environment variable also needs a restart of the container (`pnpm run up`). A file with errors is not applied: the old configuration stays, and the log shows the errors.

## Configure a repository

A repository can configure its pipeline in `.ai-factory/pipeline.yaml`: the spec approval, the spec path, the limits of the steps, the instructions of the agents, and the project check. A repository with no file uses the default pipeline. The "Repositories" page validates the file.

[docs/PIPELINE.md](PIPELINE.md) gives the default pipeline, all settings with their limits, the settings that you cannot change, and an example.

The skill `ai-factory-setup` writes `.ai-factory/` for a local folder: ask the agent "set up .ai-factory in <path>". It finds the build and check commands, runs them, moves the project rules of other agent tools to `extraInstructions`, and asks you about the trade-offs.
