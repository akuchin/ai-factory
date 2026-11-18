## Summary

Problem: each runner in `factory.yaml` is a fixed Docker host. A cloud VM that runs all the time costs too much for builds that run some hours in a day.
Solution: a runner of the type `docker` gets an optional `power` section. The factory starts the VM (Azure first, AWS EC2 later) when a run needs a slot. It deallocates the VM after `idleMinutes` with no runs. The VM and its data disk exist all the time, so the images and the build caches stay.
Order of the stories:
1. `terraform-azure`: the Terraform folder for the Azure VMs. It is independent and can run at any time.
2. `power-provider`: the `power` config, the `PowerProvider` interface, `AzureVmProvider`, the secret names, and the design docs. Nothing uses the provider yet.
3. `pool-power`: the pool state machine (start on demand, idle stop, eviction), the wiring in `main.ts`, and the factory start. Needs 2.
4. `power-dashboard`: the power state and the last start and stop times in the database, the API, and the Runners page. Needs 3.
5. `ssh-compose-docs`: the SSH key and `known_hosts` mounts and the AZURE_* names in `compose.yaml`, and the `README.md` text. Needs 2.

A runner with no `power` works as before after each story.

```mermaid
graph TD
  terraform-azure["1. terraform-azure"]
  power-provider["2. power-provider"]
  pool-power["3. pool-power"]
  power-dashboard["4. power-dashboard"]
  ssh-compose-docs["5. ssh-compose-docs"]
  power-provider --> pool-power
  pool-power --> power-dashboard
  power-provider --> ssh-compose-docs
```

## 1. terraform-azure: Terraform for Azure runner VMs

Goal: `infra/terraform/azure-runners/` makes all the Azure resources for the on-demand runners, as the issue specifies in "Terraform".

Changes:
- A resource group, a VNet, a subnet, and an NSG that blocks all inbound traffic. Port 22 opens only for `ssh_allowed_cidrs` (empty by default).
- A `runners` map variable: one VM for each key (the key is the runner name). Each item sets the VM size, Spot or regular (default Spot, eviction policy Deallocate), and the data disk size.
- For each VM: Ubuntu 24.04, the user `runner` with the SSH public key of the factory, a Standard SSD OS disk that is not ephemeral, a Standard SSD data disk, a static public IP, and an optional daily auto-shutdown (`auto_shutdown_time`).
- cloud-init: waits for the data disk, mounts it on `/var/lib/docker` and `/var/lib/containerd`, installs Docker from the Docker apt repository, adds `runner` to `docker`, and sets sshd `MaxSessions` and `MaxStartups`. Optional Tailscale with an auth key.
- A custom role on the resource group with only `virtualMachines/read`, `instanceView/read`, `start/action`, and `deallocate/action`. An optional service principal with this role and a client secret.
- Outputs: `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` (sensitive), `AZURE_SUBSCRIPTION_ID`, and the runner entries for `factory.yaml` with a `power` section.
- `README.md`, `terraform.tfvars.example`, `.terraform.lock.hcl`, and a `.gitignore` in the folder for `*.tfstate*`, `.terraform/`, and `terraform.tfvars`.

Acceptance:
- `terraform init -backend=false && terraform validate` passes in the folder.
- No change outside `infra/terraform/azure-runners/`.

## 2. power-provider: power config and the Azure VM provider

Goal: the configuration accepts `power` on a docker runner, and `AzureVmProvider` can read the state of a VM, start it, and deallocate it. The pool does not use it yet.

Changes:
- `apps/factory/src/config.ts`: an optional `power` on a runner, a discriminated union on `provider`. Only `azure-vm` (`resourceGroup`, `vm`, `idleMinutes`, default 15). `power` on a `simulated` runner is an error. The shape must let a later `aws-ec2` (`region`, `instanceId`) add one union member.
- `apps/factory/src/runner/power.ts`: `PowerProvider` with `state(): Promise<'stopped' | 'starting' | 'running' | 'stopping'>`, `start()`, `stop()`, and a factory function from the config.
- `apps/factory/src/runner/azure-vm.ts`: `AzureVmProvider` on `@azure/arm-compute` and `@azure/identity`. Map the Azure power state codes to the four states. `stop()` uses `beginDeallocate`, never `powerOff`. Inject the compute client, so a test can use a fake.
- Credentials from `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_SUBSCRIPTION_ID`. Add them to `secretEnvNames` when a runner uses `azure-vm`.
- `docs/DECISIONS.md`: section "Runners on demand" with the design and the reasons. `docs/ALTERNATIVES.md`: the rejected approaches from the issue. AWS EC2 is a planned provider, not a rejected one.

Acceptance:
- Config tests: a valid `power`, a bad provider, `power` on a simulated runner, and a runner with no `power` as before.
- `AzureVmProvider` unit tests with a fake client: state mapping, start, and stop with deallocate. No test calls Azure.
- The AZURE_* values are hidden in the log.
- All tests and the build pass.

## 3. pool-power: start on demand, idle stop, and the factory start

Goal: the pool starts a powered runner when a run needs it and deallocates it after `idleMinutes`. The factory start does not contact a stopped VM.

Changes:
- `apps/factory/src/runner/pool.ts`: a power state for each runner with a provider: `stopped`, `starting`, `ready`, `stopping`. A runner with no provider is always `ready`.
- `acquire` selects a `ready` runner with a free slot first. If there is none, it starts one `stopped` runner that the run accepts (only once for parallel runs). `starting` ends when the provider tells `running` and `health()` succeeds. More than 5 minutes fails the waiting runs with a clear error. `onWait` runs during the wait.
- An idle timer: after `idleMinutes` with no busy slots and no waiting `acquire`, the pool calls `stop()`. An `acquire` during `stopping` waits for the stop, then starts the VM again.
- An injectable clock or timers for tests. An `onPowerChange(name, state, at)` callback for story 4.
- Eviction: when a run on a powered runner fails, the pool reads the provider state. If the VM is not running, the run error tells that the runner VM was evicted and the state becomes `stopped`. Change `apps/factory/src/temporal/agent-step.ts` only as necessary for this.
- `apps/factory/src/main.ts`: make the providers from the config. Read the state of each VM before `health()` and `listOrphans`. Skip both for a VM that is not running. A running VM with no run gets the idle timer.

Acceptance:
- Pool tests with a fake `PowerProvider`: start on demand, one start for parallel runs, idle stop, no stop with a lease, `acquire` during `stopping`, a failed start (error and timeout), and eviction.
- A failed start fails the run with a clear message, and "Retry" works.
- The current pool tests pass with no change in behavior for runners with no `power`.

## 4. power-dashboard: power state on the Runners page

Goal: the Runners page shows the power state and the last start and stop times of each runner with `power`.

Changes:
- A migration in `apps/factory/src/db/migrations.ts`: `power_state` (null for no `power`), `power_started_at`, `power_stopped_at` on `runners`.
- `apps/factory/src/db/store.ts`: `syncRunners` takes the power state. A new `setRunnerPower` that notifies `runners`. `listRunners` returns the fields.
- `RunnerDto` in `packages/shared/src/api.ts`: `power: { state; lastStartedAt; lastStoppedAt } | null`.
- `main.ts` connects `onPowerChange` of the pool to the store.
- `apps/dashboard/src/views/RunnersView.vue`: the state (`stopped`, `starting`, `ready`, `stopping`) and the times.

Acceptance:
- A store test for the power fields and `setRunnerPower`.
- The Runners page shows the four states. A runner with no `power` shows as before.
- All tests, the typecheck, and the dashboard build pass.

## 5. ssh-compose-docs: SSH in the factory container and the README

Goal: the factory container can use docker over SSH to a runner VM, and the README tells how to configure it.

Changes:
- `compose.yaml`: read-only mounts of the SSH key file (for example `~/.ssh/ai-factory-runner`) and a `known_hosts` file for the runners, and an SSH config that uses them. The names of the four AZURE_* variables (no values).
- `README.md`: the `power` section, the AZURE_* variables, the SSH key and `known_hosts`, and a link to `infra/terraform/azure-runners/README.md`.

Acceptance:
- `docker compose config` passes.
- The key is a mounted file, not an environment variable.
- The README describes the configuration of a powered runner.
