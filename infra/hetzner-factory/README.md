# Factory host on Hetzner Cloud

`cloud-init.yaml` prepares an Ubuntu 24.04 server on Hetzner Cloud for the factory: PostgreSQL, Temporal, the Temporal UI, and the factory in Docker Compose. The agents do not run on this host. They run on the runner VMs (see `infra/terraform/azure-runners` and `infra/terraform/aws-runners`).

The file makes:

- The user `factory` with the SSH keys of the server and `sudo` with no password. Root cannot log in with SSH.
- Docker Engine with Compose. The container logs use the driver `local` with a size limit.
- A swap file of 4 GB.
- `fail2ban` for SSH and `unattended-upgrades`.
- The folders `~/.ai-factory/secrets`, `ssh`, and `azure` with the permissions 700. `compose.yaml` mounts them.
- The folder `~/ai-factory` for `compose.yaml`, `config/factory.yaml`, `.env`, and `infra/migrate_data.sh`.

## Design

- The factory, PostgreSQL, Temporal, and the Temporal UI move from the Mac of the author to one Hetzner Cloud server. The runners stay on Azure VMs.
- The server type is CX23 (2 vCPU, 4 GB) or CX33 (4 vCPU, 8 GB), with Ubuntu 24.04. Reason: the agents do not run on this host. In idle mode, the services use approximately 1.5 to 2 GB.
- `infra/hetzner-factory/cloud-init.yaml` prepares the server: the user `factory`, Docker with Compose, a swap file of 4 GB, `fail2ban`, and `unattended-upgrades`. A person makes the server in the Hetzner Console. No Terraform: there is only one server, and the server does not change.
- The server has no clone of the repository. It has only `compose.yaml`, `compose.override.yaml`, `factory.yaml`, `.env`, and `infra/migrate_data.sh`. The factory image comes from GHCR (see "Factory image in the registry" in `docs/DECISIONS.md`).
- The swap file is for the peaks on CX23, for example `pg_dumpall` or many open workflows.
- The server has no Azure managed identity. The factory logs in to Azure with the federated credential (see "Runners on demand" in `docs/DECISIONS.md`). The code does not change.
- The runners accept SSH only from the IPv4 address of the server (`ssh_allowed_cidrs`).
- The Hetzner Firewall allows only inbound TCP 22. The dashboard and the Temporal UI stay on `127.0.0.1`. A person opens them through an SSH tunnel.
- The variables are in `.env` next to `compose.yaml`, with the permissions 600. Reason: the server has no mise.

### Local test factory next to the server

- A local factory does not use the databases of the server. Reason: its Temporal worker takes the workflows from the same task queue, and two factories run the same tasks.
- The local factory has its own volumes, the simulated agent and runner, `github.write: false`, and the label `factory-dev`. The label keeps it away from the issues of the server.
- The SSH tunnel to the server uses the local ports 18080 and 18233. The local factory keeps 8080 and 8233.
- `pnpm tunnel:up`, `tunnel:down`, and `tunnel:status` (`infra/ssh_tunnel.sh`) run the tunnel in the background. `TUNNEL_SSH_HOST` is required. `TUNNEL_DASHBOARD_PORT` and `TUNNEL_TEMPORAL_PORT` change the local ports. The script controls `ssh` through a control socket, because `ssh -f` forks and its PID is not known.
- `infra/caddy_https.sh` reads `CADDY_HTTPS_HOST` and `CADDY_HTTPS_TARGET`. With them, Caddy sends the `https://` host of the server to the tunnel, and the local `factory.yaml` can have another `publicUrl`.

## Server

| Setting | Value |
|---|---|
| Type | CX23 (2 vCPU, 4 GB) is the minimum. CX33 (4 vCPU, 8 GB) gives space for many open workflows. |
| Location | Falkenstein or Nuremberg: near `westeurope` of the runners. |
| Image | Ubuntu 24.04 |
| Networking | Public IPv4. The runner NSG allows SSH only from a fixed address. |
| SSH keys | Your key. cloud-init copies it to the user `factory`. |
| Firewall | Inbound TCP 22 only. No other port. |
| Backups | On. PostgreSQL keeps the tasks and the Temporal history. |
| Cloud config | The content of `cloud-init.yaml`. |

Use the Hetzner Firewall, not `ufw`. Docker writes its own iptables rules, and `ufw` does not block a published port. All ports in `compose.yaml` are on `127.0.0.1`, so this is a second barrier.

## Steps

1. Make the server with the settings above. Wait 3 to 5 minutes.
2. Log in and wait for the end of cloud-init:

   ```sh
   ssh factory@<server-ip>
   cloud-init status --wait     # status: done
   docker compose version
   ```

   If the status is `error`, read `/var/log/cloud-init-output.log`.

3. Log in to GitHub Container Registry. The image `ghcr.io/akuchin/ai-factory/factory` is private, as the repository. Make a classic personal access token with only the scope `read:packages` (GHCR does not accept a fine-grained token):

   ```sh
   docker login ghcr.io -u akuchin     # the password is the token
   ```

   The factory pulls the private agent images with its own docker client (see "Private agent images" in `docs/CONFIGURATION.md`). Give it the same login. The first command must print 0: with a credential helper, the file does not contain the token.

   ```sh
   grep -c credsStore ~/.docker/config.json
   mkdir -p ~/.ai-factory/docker && chmod 700 ~/.ai-factory/docker
   cp ~/.docker/config.json ~/.ai-factory/docker/config.json && chmod 600 ~/.ai-factory/docker/config.json
   ```

   When the token expires, do the login and the copy again.

4. Copy the files from your machine. On an existing server, move the file first: `cd ~/ai-factory && mkdir -p config && mv factory.yaml config/`. The factory does not start without `config/factory.yaml`. The server has no clone of the repository: `compose.yaml` has all scripts of PostgreSQL and Temporal inline, and the factory image comes from GHCR.

   ```sh
   scp compose.yaml compose.override.yaml factory@<server-ip>:ai-factory/
   scp config/factory.yaml factory@<server-ip>:ai-factory/config/
   scp infra/migrate_data.sh factory@<server-ip>:ai-factory/infra/
   scp ~/.ai-factory/ssh/* factory@<server-ip>:.ai-factory/ssh/
   scp ~/.ai-factory/azure/federation.key factory@<server-ip>:.ai-factory/azure/
   scp ~/.ai-factory/secrets/* factory@<server-ip>:.ai-factory/secrets/
   ```

   On the server, set the permissions 600 on each file in `~/.ai-factory`.

5. Write the variables in `~/ai-factory/.env` with the permissions 600. Docker Compose reads this file. Write the same names as in `mise.local.toml`, for example `POSTGRES_PASSWORD`, `FACTORY_SESSION_KEY`, `FACTORY_APP_ID`, `FACTORY_APP_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, and the `AZURE_*` variables. A multi-line PEM key must be in base64. `FACTORY_IMAGE` selects another tag, for example `ghcr.io/akuchin/ai-factory/factory:sha-<commit>`.
6. Add the IPv4 address of the server to `ssh_allowed_cidrs` in `infra/terraform/azure-runners/terraform.tfvars`, and run `terraform apply`.
7. Move the data (see "Move of the data to another host" in `docs/DECISIONS.md`). On your machine:

   ```sh
   pnpm data:export factory-data.tar
   scp factory-data.tar factory@<server-ip>:ai-factory/
   ```

   On the server:

   ```sh
   cd ~/ai-factory
   sh infra/migrate_data.sh import factory-data.tar
   docker compose up -d --wait
   ```

   Do not use `--build`: the server has no source. Compose pulls the image of the factory because the image is not on the host.

   Do not start the factory on the old host again. Two factories with the same data start the same tasks two times.

## Dashboard access

The dashboard and the Temporal UI listen only on `127.0.0.1` of the server. Open them through an SSH tunnel. The tunnel uses the ports 18080 and 18233, so a local test factory can use 8080 and 8233 at the same time:

```sh
TUNNEL_SSH_HOST=factory@<server-ip> pnpm tunnel:up   # also tunnel:down and tunnel:status
```

`TUNNEL_DASHBOARD_PORT` and `TUNNEL_TEMPORAL_PORT` change the local ports. The log is in `data/tunnel/ssh.log`.

Then open `http://localhost:18233` for the Temporal UI. For the dashboard at the `https://` address of `publicUrl` in the `factory.yaml` of the server, start Caddy on your machine (see [HTTPS with a domain name on this host](../../docs/OTHERS.md#https-with-a-domain-name-on-this-host)):

```sh
CADDY_HTTPS_HOST=<host of publicUrl> CADDY_HTTPS_TARGET=localhost:18080 pnpm caddy:https:start
```

The OIDC callback URLs stay the same, because the browser still uses `publicUrl`.

## Local test factory

Do not connect a local factory to the databases of the server. Its Temporal worker takes the workflows of the task queue of the server, and the two factories run the same tasks.

A local factory for development has its own volumes and a test `factory.yaml`: the simulated agent and runner (the defaults), `github.write: false`, and a label that the server does not use:

```yaml
publicUrl: http://localhost:8080
github:
  write: false
repositories:
  - repo: akuchin/ai-factory
    tokenEnv: AI_FACTORY_GITHUB_TOKEN
    label: factory-dev
    labels: [hetzner]   # the runner labels: add the name or a label of your runner
```

## Update

The workflow `App images` pushes the tag `latest` after a green CI run on `master` if the images change (see "Releases" in `docs/DECISIONS.md`). `autodeploy.py` deploys it (see "Automatic deploy"). A manual deploy with no script:

```sh
cd ~/ai-factory
docker compose pull
docker compose up -d --wait
```

Copy `compose.yaml` and `compose.override.yaml` again when they change. Before a deploy, read "Workflow versions and replay" in `docs/DECISIONS.md`: some versions need a finish of the active tasks first.

## Automatic deploy

`autodeploy.py` deploys a new factory image. cron of the user `factory` starts it. It is one Python file with only the standard library: Ubuntu 24.04 has Python 3. The server pulls the image, so GitHub has no SSH access to the server.

`deploy`, every 5 minutes:

1. It reads the digest of the tag `latest` in GHCR. If the running container has this digest, it stops.
2. It pulls the image by digest. The local tag `latest` does not change yet.
3. It runs the preflight of the new image with the files of the server (see "Preflight of a factory image" in `docs/DECISIONS.md`). If the preflight fails, the old container continues.
4. It tags the new image as `latest` and runs `docker compose up -d --no-deps --wait factory`. Then 3 probes, with 20 seconds between them, check that the container is healthy, did not restart, and that `/api/health` answers.
5. If the start or a probe fails, it tags the old image as `latest` again and starts it.

- After each deploy, also a failed one, it removes the old factory images. It keeps the running image, the image of the version before it, and each image with a tag or a container.
- The local tag `latest` is always the deployed image. Thus a manual `docker compose up -d` does not start a failed image.
- A failed digest goes to a list in `~/ai-factory/.autodeploy/state.json`. The script does not try it again. The next image, or `deploy --force`, removes the block.
- A deploy changes only the services `factory` and `docs`. A change of `compose.yaml` stays manual.
- Before the factory, `deploy` updates the service `docs` (the documentation site, see `docs/site/README.md`). If the digest of `docs:latest` in GHCR is not the digest of the running container, it runs `docker compose pull docs` and `docker compose up -d --no-deps --wait docs`. This step has no preflight and no rollback, and `autodeploy.pause` does not stop it: the site is static and the tasks do not use it. If the service `docs` does not exist or its tag is not `latest`, the step does nothing. A failure of this step goes to the log and does not stop the factory deploy.
- `FACTORY_IMAGE` with a tag that is not `latest` stops the automatic deploy.

`check`, every 5 minutes, 2 minutes after `deploy`, pings healthchecks.io. healthchecks.io sends the messages. The ping is `/fail` when:

- the container does not run, is not healthy, or `/api/health` does not answer;
- the last deploy of the newest image failed. This is immediate;
- the newest image waits for a deploy for more than `--stale-after` seconds (default 3600), for example because of `autodeploy.pause` or a stopped cron;
- the script cannot read GHCR for more than `--stale-after` seconds, for example because the token expired.

When the server or cron stops, no ping comes, and healthchecks.io sends a message after its grace time. While a deploy runs, `check` does not check the container.

Setup:

1. Copy the script:

   ```sh
   scp infra/hetzner-factory/autodeploy.py factory@<server-ip>:ai-factory/infra/
   ```

2. In healthchecks.io, make a check with the period 5 minutes and the grace time 15 minutes. Connect your notification channel to it (for example Telegram). Copy its ping URL.
3. On the server, run `crontab -e` and add these lines. Write the ping URL of step 2 in `HC_PING_URL`:

   ```text
   PATH=/usr/bin:/bin
   HC_PING_URL=https://hc-ping.com/<uuid>
   */5 * * * * python3 /home/factory/ai-factory/infra/autodeploy.py deploy 2>&1 | systemd-cat -t ai-factory-deploy
   2-59/5 * * * * python3 /home/factory/ai-factory/infra/autodeploy.py check 2>&1 | systemd-cat -t ai-factory-check
   ```

   `check --stale-after <seconds>` changes the time that a new image can wait for a deploy before the ping is `/fail` (default 3600).

4. Make a test: `python3 ~/ai-factory/infra/autodeploy.py check`. The check in healthchecks.io must become green.

Commands on the server:

| Command | Result |
|---|---|
| `python3 ~/ai-factory/infra/autodeploy.py status` | The last deploy, the failed images, and the running revisions of the factory and the docs. |
| `journalctl -t ai-factory-deploy -n 50` | The log of the deploys. |
| `touch ~/ai-factory/autodeploy.pause` | Stops the automatic deploy. Remove the file to start it again. |
| `python3 ~/ai-factory/infra/autodeploy.py deploy --force` | Deploys the newest image now, also a failed image or a paused deploy. |

Before the merge of a change that old workflows cannot replay, run `touch ~/ai-factory/autodeploy.pause`. Finish or cancel the active tasks, then remove the file.

When a preflight fails because of `config/factory.yaml` or the variables of the server, correct them. The script does not try the same image again. Run `deploy --force`.

## Notes

- `pnpm run up` on a Mac builds the image from the source and gives it the same name. Do not push this image: the server is x86_64.
- cloud-init runs only at the first boot. A change of `cloud-init.yaml` has no effect on a server that exists.
- The Docker socket mount in `compose.yaml` is necessary only for a runner with `host: local`. Do not add such a runner on this host: it has no space for the agent containers.
- The volume `factory-data` keeps the run logs, the Git mirrors, and, with the `file` store, the task branches. Check the free space with `df -h /` and `docker system df`.
