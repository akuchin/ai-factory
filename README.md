# AI Factory

AI Factory moves a task from a GitHub issue to a pull request (PR). It starts coding agents and shows their work on a dashboard.

Status: stage 1. The agent and the runner are simulated. The factory only reads GitHub. See `docs/DECISIONS.md`.

## Requirements

- Docker with Docker Compose.
- Node.js 24 and pnpm 12. You need them only for development and tests.

## Configure

1. Copy `factory.example.yaml` to `factory.yaml`. Git ignores `factory.yaml`.
2. Write your Git author name and email in `factory.yaml`.
3. Set the token variables in your shell, for example with mise:
   - `KKNOW_GITHUB_TOKEN`: a GitHub token with read access to the issues of `akuchin/kknow`.
   - `CLAUDE_CODE_OAUTH_TOKEN`: not used in stage 1.

Caution: do not write token values in `factory.yaml` or `compose.yaml`. These files contain only the names of the variables.

For each new `tokenEnv` in `factory.yaml`, add the variable to the `factory` service in `compose.yaml`.

## Start

```sh
pnpm up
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

## Use

1. Add the label `factory` to an issue in a repository from `factory.yaml`.
2. The factory polls GitHub each 30 seconds. The task then shows on the board.
3. Open the task to see the live log, the time, and the cost.
4. Use **Stop** to cancel the current run. Use **Retry** to start the step again from the last checkpoint.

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
pnpm test
pnpm dev:dashboard   # Vite on http://127.0.0.1:5173 with the API of the running factory
```

## Repository layout

| Path | Content |
|---|---|
| `apps/factory` | The server: HTTP API, Temporal worker, GitHub poller |
| `apps/factory/src/temporal` | The task workflow and its activities |
| `apps/factory/src/agent` | The `Agent` interface and the simulated agent |
| `apps/factory/src/runner` | The `Runner` interface and the simulated runner |
| `apps/dashboard` | The Vue dashboard |
| `packages/shared` | Task states, the event format, and the API types |
| `infra` | Setup scripts for PostgreSQL and Temporal |
| `docs/DECISIONS.md` | Design decisions and open questions |
