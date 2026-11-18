## Summary

**Problem**: each runner is a fixed Docker host. The factory cannot start or stop a cloud VM, so a build VM runs all day and costs too much.

**Idea**: a runner gets an optional "power" section that names its Azure VM. A small power component reads the VM state, starts the VM, and deallocates it (in Azure, only "deallocate" stops the CPU cost). It gives only four states, so a later AWS component fits with no change in the runner pool (the part that gives runs to runners). The pool does not use it yet.

**What the agent will do**
1. Add the optional "power" section to the runner settings in `apps/factory/src/config.ts`, and refuse it on a simulated runner, so a wrong file fails at the start.
2. Add the power interface and its factory function in `apps/factory/src/runner/power.ts`, for the pool of the next story.
3. Add the Azure VM provider in `apps/factory/src/runner/azure-vm.ts` with the official Azure libraries: it maps the Azure states and stops only with deallocate.
4. Hide the four Azure credential variables in the run log when a runner uses Azure, and add tests with a fake Azure client.
5. Write the design in `docs/DECISIONS.md` and the rejected approaches in `docs/ALTERNATIVES.md`.

**Result**: a "power" section is ignored → it is checked, with a clear error; no VM control in the code → the code can read, start, and deallocate an Azure VM.

**No change**: the pool, the factory start, the dashboard, `compose.yaml`, `README.md`, Terraform; runners with no "power" section.

**Risks and assumptions**
- Login only with the four Azure variables (a service principal with a secret); the variables are checked when the provider is made, not when the file is read.
- Start and deallocate return when Azure accepts the request; the caller reads the state again. An unknown Azure state is an error, not a guess.

## Goal

The configuration accepts `power` on a runner of the type `docker`. `AzureVmProvider` can read the power state of an Azure VM, start it, and deallocate it. The interface fits a later `aws-ec2` provider. `RunnerPool` does not use it yet (story `pool-power`).

## Current behavior

- `FileSchema.runners` in `apps/factory/src/config.ts` has `name`, `type`, `host`, `slots`, and `pull`. The runner object is not strict, so Zod drops an unknown key such as `power` with no error.
- `apps/factory/src/runner/` has no power code. `apps/factory/package.json` has no Azure package.
- `Config.secretEnvNames` contains the token variables, the agent credentials, and the `env` secrets. `Redactor` (`apps/factory/src/events/log.ts`) replaces the values of these variables with `***`.
- `docs/DECISIONS.md` and `docs/ALTERNATIVES.md` have no section about runners on demand.

## Required behavior

- A `docker` runner can have `power`:

  ```yaml
  - name: azure-build-1
    type: docker
    host: ssh://runner@azure-build-1
    power:
      provider: azure-vm
      resourceGroup: ai-factory-runners
      vm: ai-factory-azure-build-1
      idleMinutes: 15
  ```

- `power` is a discriminated union on `provider`. The only member now is `azure-vm`. A later `aws-ec2` member (`region`, `instanceId`) is one more union member.
- `PowerProvider` gives `state()`, `start()`, and `stop()`. `createPowerProvider()` makes the provider for a `power` value.
- `AzureVmProvider` reads the instance view of the VM and maps its `PowerState/*` code:

```mermaid
flowchart LR
  running["PowerState/running"] --> R[running]
  starting["PowerState/starting"] --> S[starting]
  stopped["PowerState/stopped"] --> T[stopped]
  deallocated["PowerState/deallocated"] --> T
  stopping["PowerState/stopping"] --> P[stopping]
  deallocating["PowerState/deallocating"] --> P
  other["other code or no PowerState"] --> E[error]
```

- `PowerState/stopped` maps to `stopped`: the VM is not usable and `start()` starts it. The pool stops a VM only with deallocate, so this state comes only from an action outside the factory.

## Requirements

- R1. `FileSchema.runners[]` has an optional `power`. It is `z.discriminatedUnion('provider', [...])` with one member: `{ provider: 'azure-vm', resourceGroup: string (min 1), vm: string (min 1), idleMinutes: integer >= 1, default 15 }`. The member is `.strict()`, so an unknown key is an error.
- R2. A `power` with a `provider` that is not `azure-vm` makes `loadConfig` throw an error that names the field `provider`.
- R3. `power` on a runner of the type `simulated` makes `loadConfig` throw: `the runner "<name>" has "power", but only a runner of the type "docker" can have it.`
- R4. A runner with no `power` parses as before: the parsed object has no `power` key (or `undefined`), and the default runner list does not change.
- R5. `config.ts` exports the type `PowerConfig` (the parsed `power` value).
- R6. `apps/factory/src/runner/power.ts` exports `POWER_STATES = ['stopped', 'starting', 'running', 'stopping'] as const`, the type `PowerState`, the interface `PowerProvider { state(): Promise<PowerState>; start(): Promise<void>; stop(): Promise<void> }`, and `createPowerProvider(config: PowerConfig, env: NodeJS.ProcessEnv = process.env): PowerProvider`. The function uses a `switch` on `provider` that TypeScript checks for all members.
- R7. `apps/factory/src/runner/azure-vm.ts` exports `AzureVmProvider`. Its constructor gets the resource group, the VM name, and a client of the type `Pick<VirtualMachines, 'instanceView' | 'beginStart' | 'beginDeallocate'>` from `@azure/arm-compute`. A test gives a fake object.
- R8. `state()` calls `instanceView(resourceGroup, vm)`, takes the first status with a code that starts with `PowerState/`, and maps it as in the diagram. An unknown code or no `PowerState/` status throws an error that contains the VM name and the code.
- R9. `start()` calls `beginStart(resourceGroup, vm)` and returns when Azure accepts the request. It does not wait for the end of the operation.
- R10. `stop()` calls `beginDeallocate(resourceGroup, vm)` and returns when Azure accepts the request. No code in the factory calls `powerOff` or `beginPowerOff`.
- R11. An Azure error in `state()`, `start()`, or `stop()` gives an error with the action, the VM name, and the Azure message.
- R12. For `azure-vm`, `createPowerProvider` reads `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, and `AZURE_SUBSCRIPTION_ID` from `env`. It makes `ClientSecretCredential` (`@azure/identity`) and `ComputeManagementClient` (`@azure/arm-compute`), and gives `client.virtualMachines` to `AzureVmProvider`. A missing or empty variable throws an error with the names of all missing variables. The error does not contain a value.
- R13. When one or more runners have `power.provider: azure-vm`, `secretEnvNames` contains the four `AZURE_*` names. With no such runner, it does not contain them.
- R14. `apps/factory/package.json` has `@azure/arm-compute` and `@azure/identity` in `dependencies`, and `pnpm-lock.yaml` is updated.
- R15. `docs/DECISIONS.md` has a new section "Runners on demand" (in "Stage 3 decisions" or after it). It tells: the VM exists all the time and the factory only starts and deallocates it; the reason (the data disk keeps the images and the build caches, a deallocated VM costs only the disks and the IP); deallocate and never "stop" with no deallocate (a stopped VM still costs the CPU price); Spot with the eviction policy "Deallocate"; the four provider states and the pool states (`stopped`, `starting`, `ready`, `stopping`); the idle stop after `idleMinutes`; the credentials and the role that can only read, start, and deallocate VMs; AWS EC2 as a planned second provider. The section "Runners" gets one line that points to it.
- R16. `docs/ALTERNATIVES.md` has a section "Runners on demand" with the date 2026-11-18 and the reasons, and one row in the summary table, for: Hetzner Cloud (a powered-off server costs the full price), a new VM for each build, only a snapshot with no data disk, Kubernetes with an autoscaler, Nomad, a NAT gateway, `az vm stop` with no deallocate, an ephemeral OS disk, and `DefaultAzureCredential` (it tries other login methods, for example the Azure CLI of the host, so the identity is not clear). AWS EC2 is not in this file.
- R17. `pnpm -r typecheck`, the factory tests, and the build pass. No test calls Azure.

## Design

- `config.ts`:
  - `const AzureVmPower = z.object({ provider: z.literal('azure-vm'), resourceGroup: z.string().min(1), vm: z.string().min(1), idleMinutes: z.number().int().min(1).default(15) }).strict();`
  - `const PowerSchema = z.discriminatedUnion('provider', [AzureVmPower]);` A later `AwsEc2Power` goes into this array.
  - The runner object gets `power: PowerSchema.optional()`.
  - `export type PowerConfig = z.infer<typeof PowerSchema>;`
  - In `loadConfig`, after the parse, a loop on `parsed.data.runners` throws R3 with `bad(...)`.
  - `export const AZURE_ENV = ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_SUBSCRIPTION_ID'] as const;` in `runner/azure-vm.ts`. `config.ts` adds them to `secretEnvNames` when a runner has `power?.provider === 'azure-vm'`. The import goes from `config.ts` to `azure-vm.ts`; `azure-vm.ts` must then import only the type `PowerConfig` from `config.ts` (`import type`), so there is no runtime cycle. If this is not clean, put `AZURE_ENV` in `power.ts` or in `config.ts`.
  - The subscription ID and the tenant ID are GUIDs (36 characters), so `Redactor` (minimum 8 characters) hides them.
- `runner/power.ts`: the types of R6 and `createPowerProvider`. For `azure-vm` it calls a function of `azure-vm.ts`, for example `azureVmProvider(config, env)`, which does R12.
- `runner/azure-vm.ts`:
  - `type VmClient = Pick<VirtualMachines, 'instanceView' | 'beginStart' | 'beginDeallocate'>`.
  - `class AzureVmProvider implements PowerProvider { constructor(resourceGroup, vm, client: VmClient) }`.
  - A constant map from the Azure code to `PowerState`: `running`, `starting`, `stopped`, `deallocated`, `stopping`, `deallocating`.
  - `start()` and `stop()` `await` the `begin*` call (the poller comes back after Azure accepts the request) and do not call `pollUntilDone()`. Reason: the pool controls the wait, the heartbeat, and the 5-minute limit, and reads `state()`.
- No change in `main.ts`, `pool.ts`, or `types.ts`.

## Tests

- `apps/factory/test/config.test.ts`:
  - A `docker` runner with a valid `power`: the parsed runner has `power` with `idleMinutes: 15` when the file does not set it.
  - `provider: gcp-vm`: `loadConfig` throws (R2).
  - An unknown key in `power`, and `idleMinutes: 0`: `loadConfig` throws.
  - `power` on a `simulated` runner: `loadConfig` throws the R3 message.
  - A runner with no `power`: the parsed runner is as before (R4).
  - `secretEnvNames` contains the four `AZURE_*` names with an `azure-vm` runner and does not contain them with no such runner (R13).
- New `apps/factory/test/azure-vm.test.ts` with a fake client (plain functions that record the calls):
  - `state()` for each of the six codes gives the mapped state. The fake status list also has a `ProvisioningState/succeeded` status before the power status.
  - An unknown `PowerState/` code and a list with no power status throw an error with the VM name.
  - `start()` calls `beginStart` with the resource group and the VM name.
  - `stop()` calls `beginDeallocate` with the resource group and the VM name. The fake has no `powerOff`.
  - A rejected fake call gives an error with the action and the VM name (R11).
  - `createPowerProvider` with a missing `AZURE_CLIENT_SECRET` throws an error with this name and with no value of the other variables (R12).
  - `createPowerProvider` with all four variables gives an `AzureVmProvider`. The test does not call a method, so it does not call Azure.
- `Redactor` test, or a check in `config.test.ts`: with `AZURE_CLIENT_SECRET` set and an `azure-vm` runner, `new Redactor(config.secretEnvNames, env).redact(text)` hides the value.

## Out of scope

- The use of the provider in `RunnerPool`, the idle stop, the factory start, and the Spot eviction error (story `pool-power`).
- The power state on the Runners page and in the database (story `power-dashboard`).
- The `AZURE_*` names in `compose.yaml`, the SSH key mount, and `README.md` (story `ssh-compose-docs`).
- The Terraform files (story `terraform-azure`).
- The `aws-ec2` provider.
- A check that two runners do not use the same VM.
