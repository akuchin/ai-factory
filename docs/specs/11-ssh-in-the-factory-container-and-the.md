## Summary

**Problem**
- A runner on a cloud VM is reached with docker over SSH. The factory container has no SSH key, no list of known host keys, and no Azure login names, so a powered runner cannot work when the factory runs with `pnpm run up`.
- The README does not tell an operator how to configure a runner that the factory starts and stops.

**Idea**
- The operator puts the runner key and the known host keys in one private folder on the host, outside the repository. Docker mounts this folder read-only into the factory container, and a small SSH client setting in the container points SSH to these two files.
- The key stays a file on the disk, as the project secrets do. It never goes into an environment variable or the log.

**What the agent will do**
1. Add to `compose.yaml` a read-only mount of the SSH folder, the SSH client setting for the factory container, and the names of the four Azure login variables, so docker over SSH and the Azure login work in the container.
2. Add to `README.md` a section on powered runners: the `power` part of a runner in `factory.yaml`, the Azure variables, how to make the key and the known host keys, and a link to the Terraform guide of the Azure VMs.
3. Add the SSH mount to the "Runners on demand" decision in `docs/DECISIONS.md`, and the rejected ways to give the key to `docs/ALTERNATIVES.md`.

**Result**
- Before: a powered runner fails in the factory container with no key, and the operator must guess the setup. After: the operator copies two files into a folder, sets four variables, and the runner works.

**No change**
- The factory code, the runner pool, the Azure provider, the Terraform files, and the image of the factory. A runner with no SSH or a local runner works as before.

**Risks and assumptions**
- One folder for the key and the host keys, not two separate file mounts (see the open question): a missing file then gives no wrong folder on the host.
- The SSH setting applies to all SSH hosts of the factory container. The factory uses SSH only for docker runners.
- The inline setting needs Docker Compose 2.23.1 or later.
- The SSH key file must have the permissions 600 on the host, or SSH refuses it.

## Goal

The factory container can use docker over SSH to a runner VM with a key from a mounted file. The README tells an operator how to configure a runner with `power`.

## Current behavior

- `compose.yaml` mounts `factory.yaml`, the data volume, the project secrets folder (`/secrets`), and the Docker socket. It mounts no SSH key and no `known_hosts` file.
- The factory image (`Dockerfile`) has `openssh-client`. The factory process runs as `root`. The image has no SSH client settings of the factory.
- The Docker runner sets `DOCKER_HOST=ssh://user@host` for a runner with an `ssh://` host (`apps/factory/src/runner/docker.ts`). The docker client then runs `ssh`. With no key and no known host key, the connection fails.
- `apps/factory/src/config.ts` requires `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, and `AZURE_SUBSCRIPTION_ID` when a runner has `power.provider: azure-vm`. `compose.yaml` does not pass these variables to the factory container.
- `README.md` tells only `host: local` or `host: ssh://user@host` for `runners`. It does not tell `power`, the Azure variables, the key, or `known_hosts`.
- `infra/terraform/azure-runners/README.md` tells how to make the VMs, print the `AZURE_*` values and the runner entries, and add host keys with `ssh-keyscan`.

## Required behavior

- The operator keeps the SSH files in one folder on the host. The default folder is `~/.ai-factory/ssh`. The variable `FACTORY_SSH_DIR` changes it.
- The folder contains `id_ed25519` (the private key of the factory) and `known_hosts` (the host keys of the runner VMs).
- The factory container sees the folder read-only at `/ssh`.
- `ssh` in the factory container uses `/ssh/id_ed25519` and `/ssh/known_hosts`, and refuses a host with an unknown or changed host key. It never asks a question.
- The factory container gets the four `AZURE_*` variables from the shell of the operator. An unset variable is empty, as for the tokens.

## Requirements

- R1. `docker compose config` passes with no `FACTORY_SSH_DIR` and no `AZURE_*` variables set, and with all of them set.
- R2. The `factory` service of `compose.yaml` has a bind mount of `${FACTORY_SSH_DIR:-${HOME}/.ai-factory/ssh}` on `/ssh` with read only.
- R3. The `factory` service mounts an SSH client file at `/etc/ssh/ssh_config.d/ai-factory.conf`. The file is defined inline in `compose.yaml` (`configs` with `content`). It sets, for `Host *`: `IdentityFile /ssh/id_ed25519`, `IdentitiesOnly yes`, `UserKnownHostsFile /ssh/known_hosts`, `StrictHostKeyChecking yes`, `BatchMode yes`, `ConnectTimeout 10`, and `ServerAliveInterval 15`.
- R4. In the container, `ssh -G runner@example` prints `identityfile /ssh/id_ed25519`, `userknownhostsfile /ssh/known_hosts`, `stricthostkeychecking true`, and `batchmode yes`.
- R5. The `environment` of the `factory` service has `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, and `AZURE_SUBSCRIPTION_ID`, each in the form `${NAME:-}`. `compose.yaml` contains no value of these variables and no key text.
- R6. No environment variable of `compose.yaml` contains the SSH key. The key reaches the container only as a file in the mount.
- R7. `README.md` has a section on powered runners with:
  - an example runner with `type: docker`, `host: ssh://runner@<host>`, and the `power` section (`provider: azure-vm`, `resourceGroup`, `vm`, `idleMinutes`), with the meaning of each field;
  - the four `AZURE_*` variables, where they come from (`terraform output`), and that they go to `mise.local.toml`, not to `factory.yaml` or `compose.yaml`;
  - the commands to make the folder (permissions 700), the key (`ssh-keygen -t ed25519 -f ~/.ai-factory/ssh/id_ed25519 -N ""`, permissions 600), and the `known_hosts` file (`ssh-keyscan -H <host> >> ~/.ai-factory/ssh/known_hosts`);
  - that the public key (`id_ed25519.pub`) is `ssh_public_key` of the Terraform variables;
  - `FACTORY_SSH_DIR` to use a different folder;
  - a link to `infra/terraform/azure-runners/README.md`;
  - a command to test the connection: `docker compose exec factory docker -H ssh://runner@<host> info`.
- R8. The `runners` line of the settings table in `README.md` tells that a `docker` runner can have `power`, with a link to the new section.
- R9. The "Runners on demand" section of `docs/DECISIONS.md` has the SSH mount decision with its reason. `docs/ALTERNATIVES.md` has the rejected ways (see Design).

## Design

### `compose.yaml`

Add a top-level `configs` entry and use it in the `factory` service:

```yaml
configs:
  factory-ssh:
    content: |
      Host *
        IdentityFile /ssh/id_ed25519
        IdentitiesOnly yes
        UserKnownHostsFile /ssh/known_hosts
        StrictHostKeyChecking yes
        BatchMode yes
        ConnectTimeout 10
        ServerAliveInterval 15
```

In the `factory` service:

```yaml
    configs:
      - source: factory-ssh
        target: /etc/ssh/ssh_config.d/ai-factory.conf
    volumes:
      # SSH files for docker runners with an ssh:// host: id_ed25519 and known_hosts.
      # The folder is outside the repository. Keep the permissions 700 on the folder and 600 on the key.
      - ${FACTORY_SSH_DIR:-${HOME}/.ai-factory/ssh}:/ssh:ro
```

And the four Azure names in `environment`, after the project secrets, with one comment line: the variables are for runners with `power.provider: azure-vm`.

Reasons:

- The setting goes to `/etc/ssh/ssh_config.d/`. The `ssh_config` of Debian includes `*.conf` from this folder. SSH checks the owner and the permissions of `~/.ssh/config`, but not of the system file. A bind mount of a user file can have a host owner, and SSH then refuses it.
- An inline `configs` entry keeps the setting in `compose.yaml`. The factory image does not change.
- One folder, not two file mounts: Docker makes a missing source of a bind mount as an empty folder. For a file mount, a missing key file then becomes a folder on the host with the name of the key. With one folder, an operator with no SSH runners gets only an empty folder `~/.ai-factory/ssh`, and the factory starts.
- A dedicated folder, not `~/.ssh`: `~/.ssh` contains the other private keys of the operator.
- SSH runs as `root` in the container. SSH checks the permissions of a key only when the key file has the uid of the user, so a key with a host owner is accepted. On Docker Desktop, the owner can show as `root`; then the key must have the permissions 600. The README tells to use 600.
- `StrictHostKeyChecking yes` and `BatchMode yes`: the factory has no terminal. A question of SSH stops the docker command until a timeout. An unknown host fails at once with a clear error.
- `ConnectTimeout 10`: a connection to a deallocated VM fails quickly. The pool waits with its own limit for a start.
- `ServerAliveInterval 15`: a long `docker exec` over SSH finds a lost connection, for example after a Spot eviction.

### `README.md`

- A new section "Runners on demand" under "Configure", after "Other settings in `factory.yaml`". Content as in R7. Simplified Technical English, as the rest of the README.
- Tell the sequence: make the key, run Terraform with the public key, copy the `AZURE_*` values and the runner entries, add the host keys, restart the factory (`pnpm restart:factory`, or `pnpm run up` after a change of `compose.yaml`).
- Tell that the factory starts the VM when a run needs it and deallocates it after `idleMinutes` with no run. Do not describe the pool internals.

### Docs

- `docs/DECISIONS.md`, "Runners on demand": one bullet group on the SSH files (folder, path `/ssh`, the system SSH file, the reasons above).
- `docs/ALTERNATIVES.md`: the key in an environment variable (it can go to the log and to child processes); a mount of `~/.ssh` (all keys of the operator); two file mounts (a missing file makes a folder on the host); the setting in `~/.ssh/config` (SSH checks its owner); `StrictHostKeyChecking accept-new` (it accepts a wrong host at the first connection).

```mermaid
flowchart LR
  H["Host folder ~/.ai-factory/ssh"] -- "read-only mount" --> S["/ssh in the factory container"]
  C["SSH setting from compose.yaml"] --> SSH["ssh client"]
  S --> SSH
  D["docker client, DOCKER_HOST=ssh://"] --> SSH
  SSH -- "port 22" --> VM["Runner VM with Docker"]
```

## Tests

- `docker compose config` with no `FACTORY_SSH_DIR` and no `AZURE_*` variables: it passes (R1). With all set to test values: it passes, and the output shows the mount source from `FACTORY_SSH_DIR` (R1, R2).
- `docker compose config` output: the `factory` service has the `/ssh` mount with `read_only: true`, the config target `/etc/ssh/ssh_config.d/ai-factory.conf`, and the four `AZURE_*` names (R2, R3, R5).
- `grep` of `compose.yaml`: no `BEGIN OPENSSH PRIVATE KEY`, and no environment variable with `KEY` or `SSH` that holds a key (R5, R6).
- Manual, when Docker is available: `docker compose run --rm --no-deps factory ssh -G runner@example` prints the values of R4.
- Manual: read the README section against the list in R7 and R8. Check that the link to `infra/terraform/azure-runners/README.md` works.
- No unit test changes. The current tests pass.

## Out of scope

- The start on demand, the idle stop, and the factory start (story `pool-power`).
- The power state on the Runners page (story `power-dashboard`).
- The `power` schema and the Azure provider (story `power-provider`, merged).
- The Terraform files (story `terraform-azure`, merged).
- An SSH connection reuse (`ControlMaster`). The VMs allow many sessions.
- A separate key for each runner.
