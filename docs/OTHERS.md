# Other topics

This document tells how to open the dashboard over HTTPS, how to move the factory to another host, how to install it in Kubernetes, and how to develop it. [Start](../README.md#start) in README.md gives the basic steps. The dashboard and the task flow are in [USAGE.md](USAGE.md). The settings are in [CONFIGURATION.md](CONFIGURATION.md).

## HTTPS with a domain name on this host

To open the dashboard at the `https://` address in `publicUrl`, use Caddy with its local certificate authority:

1. Install Caddy: `brew install caddy`.
2. Add `127.0.0.1 <host of publicUrl>` to `/etc/hosts`.
3. Make sure that no other application uses ports 80 and 443.
4. Run `pnpm caddy:https:start`. At the first start, macOS asks for your password to trust the Caddy root certificate.

`pnpm caddy:https:stop` stops Caddy. `pnpm caddy:https:status` shows if Caddy runs. The log is in `data/caddy/caddy.log`.

Caddy reads the host from `publicUrl` in `config/factory.yaml` (or `factory.yaml`) and sends the requests to `localhost:8080`. Two variables change this:

- `CADDY_HTTPS_HOST`: the host name of the certificate, in place of the host of `publicUrl`. Then `publicUrl` of this host can be a local test value.
- `CADDY_HTTPS_TARGET`: the address that Caddy sends the requests to. The default is `localhost:8080`.

A `publicUrl` that is not a loopback address needs a login: set `authProviders`, or the factory rejects the configuration. A loopback address is `localhost`, a host that ends in `.localhost`, `127.x.x.x`, or `[::1]`. See [Login with OIDC providers](CONFIGURATION.md#login-with-oidc-providers).

For the dashboard of a factory on a server, open an SSH tunnel to it with `pnpm tunnel:up` (`infra/ssh_tunnel.sh`). Set `TUNNEL_SSH_HOST` to the server. The tunnel opens the dashboard on `localhost:18080` (`TUNNEL_DASHBOARD_PORT`) and the Temporal UI on `localhost:18233` (`TUNNEL_TEMPORAL_PORT`). `pnpm tunnel:down` closes it, and `pnpm tunnel:status` shows its state. To open the tunnel with the domain name of the server over HTTPS:

```sh
CADDY_HTTPS_HOST=factory.example.com CADDY_HTTPS_TARGET=localhost:18080 pnpm caddy:https:start
```

## Move the factory to another host

The data is in two volumes: `postgres-data` (the databases `factory`, with the logs of the active runs, `temporal`, and `temporal_visibility`) and `factory-data` (the Git mirrors, and, with the `file` store, the logs of finished runs, the task branches, and the screenshots). With `storage.type` `azure-blob` or `s3`, the task branches, the logs of finished runs, and the screenshots are in the cloud store, so they need no copy: the volume has no task branch that the store does not have. The factory makes the mirrors again. See [Object store](CONFIGURATION.md#object-store).

1. On the old host, when no run is active:

   ```sh
   pnpm data:export factory-data.tar
   scp factory-data.tar user@server:ai-factory/
   ```

   The command stops the factory, Temporal, and the Temporal UI, and leaves them stopped. Do not start them again: two factories with the same data start the same tasks two times.

2. Copy `config/factory.yaml`, the tokens, and these folders to the new host, if they exist:

   - `~/.ai-factory/secrets`: the project secrets (permissions 700 and 600).
   - `~/.ai-factory/ssh`: the SSH keys of the remote runners.
   - `~/.ai-factory/azure`: the Azure login of the runners on demand.
   - `~/.ai-factory/docker`: the Docker login for private images.

   `compose.yaml` mounts these folders. The variables `FACTORY_SECRETS_DIR`, `FACTORY_SSH_DIR`, `FACTORY_AZURE_DIR`, and `FACTORY_DOCKER_DIR` change the paths.

3. On the new host, in a clone of the repository:

   ```sh
   pnpm data:import factory-data.tar
   pnpm run up
   ```

   A server with no clone uses the image from GHCR, for example with a deploy script in `infra/`.

   The command stops if the database `factory` or the volume `factory-data` is not empty. The errors `role "factory" already exists` and `current user cannot be dropped` are expected.

## Kubernetes

The Helm chart `charts/ai-factory` installs the factory, the MCP server, Temporal, and PostgreSQL in a cluster. The factory pod has no Docker socket, so the runners are `ssh://` hosts. See [charts/ai-factory/README.md](../charts/ai-factory/README.md).

## Develop

```sh
pnpm install
pnpm typecheck
pnpm test            # the Docker tests run only if the image ai-factory-base exists (pnpm images)
pnpm lint            # Biome: lint and format check (warnings are allowed)
pnpm format          # Biome: write the format to all files
pnpm dev:dashboard   # Vite on http://127.0.0.1:5173 with the API of the running factory
pnpm docs:dev        # the documentation site in development mode
pnpm docs:build      # build the documentation site
```

`pnpm build` writes `apps/dashboard/components.d.ts`, the types of the Nuxt UI components. Run it and commit the file after the first use of a Nuxt UI component, or when `typecheck` or the path test of the dashboard reports the file.

A schema change is a new file in `apps/factory/migrations` with the next free number. Do not change an applied file. Before the merge, make sure that no other branch has the same number. A parallel branch can have a lower number than an applied one: the start applies it.

See [docs/site/README.md](site/README.md) for the documentation site.

Renovate (`renovate.json`) opens a PR each Monday when Claude Code, Copilot CLI, or OpenCode has a new version. The PR changes the version in `apps/factory/factory.defaults.yaml`. Dependabot updates the other dependencies.

To release the MCP server, see [Release](MCP.md#release) in MCP.md.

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
| `infra` | The data move, the local HTTPS, and the SSH tunnel scripts (`migrate_data.sh`, `caddy_https.sh`, `ssh_tunnel.sh`), and the deploy script of a factory server |
| `infra/terraform/azure` | The Terraform for Azure: the VMs of the runners on demand and the object store |
| `infra/terraform/aws` | The Terraform for AWS: the VMs of the runners on demand and the object store |
| `infra/images` | The images of the agents: `ai-factory-base` and `ai-factory-web` |
| `charts/ai-factory` | The Helm chart for Kubernetes |
| `README.md` | The quick start with the simulated agent, the start, and the basic use |
| `docs/USAGE.md` | The dashboard pages, the spec review, epics, reports, API tokens, and the settings page |
| `docs/OTHERS.md` | HTTPS on this host, the move to another host, Kubernetes, and the development |
| `docs/SIMULATION.md` | The simulated agent: the `sim` block and `sim:seed` |
| `docs/MCP.md` | The MCP server: the tools, the connection, and the variables |
| `docs/CONFIGURATION.md` | The settings of `factory.yaml`, the variables, the access, and the runners |
| `docs/ARCHITECTURE.md` | The parts of the factory, the data flows, and the life of a task, with diagrams |
| `docs/PIPELINE.md` | The settings of `.ai-factory/pipeline.yaml` |
| `docs/PROMPTS.md` | The prompt templates of the agents and their variables |
| `docs/DECISIONS.md` | Design decisions and open questions |
| `docs/site` | The documentation site (VitePress) |
| `SECURITY.md` | The security model and the known gaps |
