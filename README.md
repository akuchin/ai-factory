# AI Factory

AI Factory moves a task from a GitHub issue to a pull request (PR). You add a label to an issue. The factory starts coding agents (Claude Code, Copilot CLI, or OpenCode) in Docker containers and shows their work on a dashboard.

A task goes through steps: a spec, a plan, the code, a check, a review, and a QA run. A person approves the spec in the dashboard. The factory opens the PR, and it does a new round when a reviewer selects "Request changes". A large task becomes an epic with stories. [Temporal](https://temporal.io) keeps the state of each task, so a restart continues from the last step.

AI Factory is a pet project of one author. The factory develops its own repository. Each repository can configure its pipeline in `.ai-factory/pipeline.yaml`. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the parts and [docs/DECISIONS.md](docs/DECISIONS.md) for the design decisions.

Before you start the factory with real agents, read [SECURITY.md](SECURITY.md). An agent runs with all permissions in its container and gets the tokens of its run.

## Requirements

- Docker with Docker Compose 2.23.1 or later.
- Node.js 24 and pnpm 12, for `sim:seed`, development, and tests.
- The `gh` CLI with write access to the issues of the test repository, for step 1 of the quick start and for `sim:seed`.
- For real agents: the agent images. The default images are private to the author. See the checklist in [From the simulated agent to a real agent](docs/CONFIGURATION.md#from-the-simulated-agent-to-a-real-agent).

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

5. Make a test issue (see [Make test issues with `sim:seed`](docs/SIMULATION.md#make-test-issues-with-simseed)), and open http://localhost:8080:

   ```sh
   pnpm install
   pnpm sim:seed --repo <you>/<test-repo> simple
   ```

For real agents, configure the factory first: see [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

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
| `127.0.0.1:8090` | MCP server over HTTP. Set `FACTORY_MCP_PORT` to use a different port. See [docs/MCP.md](docs/MCP.md). |

Other commands:

- `pnpm logs`: show the factory log.
- `pnpm restart:factory`: restart the factory. Tasks continue from the last step. An agent run continues in its container, and the factory connects to it again in `reconnectSeconds`.
- `pnpm down`: stop all services. The data stays in Docker volumes.
- `docker compose run --rm --no-deps factory node --import tsx src/check.ts`: the preflight of the factory image. It loads `factory.yaml` and the variables, checks the Docker endpoint of each local runner, connects to PostgreSQL and to Temporal, and stops. The exit code 0 means that the image can start with this configuration. A missing token variable is a warning. You can run it next to the running factory.

Caution: `pnpm up` is the pnpm command `update`. Use `pnpm run up`.

For an `https://` address on this host, see [HTTPS with a domain name on this host](docs/OTHERS.md#https-with-a-domain-name-on-this-host).

The factory container runs as root. The container has the Docker socket of the host, and access to this socket gives root access to the host. Thus a user that is not root would not make the host safer.

## Use

1. Add the label `factory` to an issue in a repository from `factory.yaml`. The factory takes only an issue of an owner, a member, or a collaborator of the repository (or of a GitHub App), and gives the agent only their comments. With `authors: any` in the repository settings, it takes all authors. See `authors` in [Add a repository](docs/CONFIGURATION.md#add-a-repository) and [SECURITY.md](SECURITY.md).
2. The factory polls GitHub each `pollIntervalSeconds` (default 30 seconds). The task then shows on the board.
3. Open the task to see the live log, the time, and the cost. The page also shows the spec, the task branch, and the PR.
4. Use **Stop** to cancel the current run. Use **Retry** to start the step again from the last checkpoint.

To start the task from another branch than the default branch, add a label `base:<branch>` (see [A target branch for a task](docs/CONFIGURATION.md#a-target-branch-for-a-task)).

The issue gets one status label:

| Label | Meaning |
|---|---|
| `factory-working` | An agent works, or the task waits for a runner. |
| `factory-needs-you` | The task waits for a person: a spec review, a problem in the spec, an epic decision, or a stopped task. |
| `factory-failed` | A step failed. Use **Retry**. |
| `factory-pr-checks` | The PR is open and the factory waits for its CI checks. |
| `factory-pr-ready` | The PR is open and its CI checks ended. |
| `factory-done` | The PR is merged or closed, or the task is cancelled. |

A task goes through these steps:

1. The spec agent writes the spec. The factory checks the Mermaid diagrams.
2. The factory adds a comment with a link to the spec to the issue. You review the spec on the task page. Use 💬 next to a block to comment. **Request changes** sends all open comments to the agent in one run. **Approve** commits the spec to the task branch.
3. The code agent writes the code. Then the factory runs the check of the project, if the pipeline has one.
4. The review agent and the QA agent check the code at the same time. A blocking finding sends the task back to the code step.
5. The factory opens the PR. The PR description has the link to the approved spec, the summary of the code agent, one line for each fix round, the differences from the spec, the evidence of the checks, the review notes, and the commits. A draft PR at the round limit also has the open findings.

The dashboard pages, the spec review, epics, reports, and API tokens are in [docs/USAGE.md](docs/USAGE.md).

## Next steps

- [docs/CONFIGURATION.md](docs/CONFIGURATION.md): the settings of the factory for real agents.
- [docs/USAGE.md](docs/USAGE.md): the dashboard, the spec review, epics, reports, and API tokens.
- [docs/OTHERS.md](docs/OTHERS.md): HTTPS on this host, the move to another host, Kubernetes, and the development.
- [docs/SIMULATION.md](docs/SIMULATION.md): the simulated agent, the `sim` block, and `sim:seed`.
- [docs/MCP.md](docs/MCP.md): the MCP server, so that a coding agent can read the factory.
- [docs/PIPELINE.md](docs/PIPELINE.md): the pipeline of a repository in `.ai-factory/pipeline.yaml`.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): the parts of the factory and the life of a task.
- [SECURITY.md](SECURITY.md): the security model and the known gaps.

## License

Apache License 2.0. See [LICENSE](LICENSE).
