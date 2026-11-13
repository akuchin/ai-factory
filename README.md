# AI Factory

AI Factory moves a task from a GitHub issue to a pull request (PR). It starts coding agents and shows their work on a dashboard.

Status: stage 2. Claude Code runs in one Docker container for each run. The factory can push the task branch, open the PR, and set the status labels. See `docs/DECISIONS.md`.

## Requirements

- Docker with Docker Compose.
- Node.js 24 and pnpm 12. You need them only for development and tests.

## Configure

1. Copy `factory.example.yaml` to `factory.yaml`. Git ignores `factory.yaml`.
2. Write your Git author name and email in `factory.yaml`.
3. Set the token variables in your shell, for example with mise:
   - `KKNOW_GITHUB_TOKEN`: a fine-grained GitHub token for `akuchin/kknow` only. Read access to the issues is enough while `github.write` is `false`. For `github.write: true`, the token needs write access to Contents, Pull requests, and Issues.
   - `CLAUDE_CODE_OAUTH_TOKEN`: the token from `claude setup-token`. Only the `claude` command in the agent container gets it.
4. Build the agent images:

   ```sh
   pnpm images
   ```

   The images are `factory/agent-base:1` (Node.js, Git, Claude Code) and `factory/agent-rust-tauri:1` (Rust, pnpm, and the Tauri libraries for `akuchin/kknow`). A remote runner host needs the same images.

Settings of stage 2 in `factory.yaml`:

| Setting | Meaning |
|---|---|
| `agent` | `claude-code` or `simulated`. The simulated agent needs no tokens and no containers. |
| `claude.model` | A model alias or name. No value: the default model of Claude Code. |
| `github.write` | `false`: the factory only reads GitHub, and the task branch stays in the factory. `true`: the factory pushes the branch, opens the PR, and sets the labels and comments. |
| `environments` | Templates with the container image and the cache volumes. A repository selects one with `environment`. |
| `runners` | `type: docker` with `host: local` or `host: ssh://user@host`. `slots` is the number of parallel runs. |

Caution: do not write token values in `factory.yaml` or `compose.yaml`. These files contain only the names of the variables.

For each new `tokenEnv` in `factory.yaml`, add the variable to the `factory` service in `compose.yaml`.

## Start

```sh
pnpm run up
```

This command starts PostgreSQL, Temporal, the Temporal UI, and the factory. All ports use `127.0.0.1`.

| Address | Service |
|---|---|
| http://localhost:8080 | Dashboard and API |
| http://localhost:8233 | Temporal UI |
| `127.0.0.1:7233` | Temporal server |
| `127.0.0.1:5432` | PostgreSQL. Set `FACTORY_PG_PORT` to use a different port. |

Other commands:

- `pnpm logs`: show the factory log.
- `pnpm restart:factory`: restart the factory. Tasks continue from the last step.
- `pnpm down`: stop all services. The data stays in Docker volumes.

Caution: `pnpm up` is the pnpm command `update`. Use `pnpm run up`.

## Use

1. Add the label `factory` to an issue in a repository from `factory.yaml`.
2. The factory polls GitHub each 30 seconds. The task then shows on the board.
3. Open the task to see the live log, the time, and the cost. The page also shows the spec, the task branch, and the PR.
4. Use **Stop** to cancel the current run. Use **Retry** to start the step again from the last checkpoint.

A task goes through these steps: spec, code, then review and QA at the same time. A blocking finding sends the task back to the code step. In stage 2 the factory approves the spec automatically. The spec review in the dashboard comes in stage 3.

The agent container gets no GitHub token. The factory keeps a Git mirror of each repository in its data volume. It gives the container a `git bundle` and takes the new commits back as a bundle. Then the factory pushes the branch `factory/<issue number>` itself.

The simulated agent reads markers in the issue text:

| Marker | Result |
|---|---|
| `sim:fail` | The code step fails one time. |
| `sim:review` | The review agent returns a blocking finding in the first round. |
| `sim:qa` | The QA agent returns a blocking finding in the first round. |
| `sim:loop` | The review agent always returns a blocking finding. The task gets a draft PR. |

## Develop

```sh
pnpm install
pnpm typecheck
pnpm test            # the Docker test runs only if the image factory/agent-base:1 exists
pnpm dev:dashboard   # Vite on http://127.0.0.1:5173 with the API of the running factory
```

## Repository layout

| Path | Content |
|---|---|
| `apps/factory` | The server: HTTP API, Temporal worker, GitHub poller |
| `apps/factory/src/temporal` | The task workflow and its activities |
| `apps/factory/src/agent` | The `Agent` interface, the Claude Code agent, its prompts, and the simulated agent |
| `apps/factory/src/runner` | The `Runner` interface, the Docker runner, and the simulated runner |
| `apps/factory/src/git` | The Git mirrors of the target repositories |
| `apps/factory/src/github` | GitHub access and the PR description |
| `apps/dashboard` | The Vue dashboard |
| `packages/shared` | Task states, the event format, and the API types |
| `infra` | Setup scripts for PostgreSQL and Temporal |
| `infra/images` | The agent images |
| `docs/DECISIONS.md` | Design decisions and open questions |
