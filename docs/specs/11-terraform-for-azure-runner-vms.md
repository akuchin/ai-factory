## Summary

**Problem**
- An operator who wants on-demand cloud runners must make the Azure network, the VMs, the disks, the access role, and the factory credentials by hand. This is slow, and a small error (an ephemeral OS disk, a wrong disk mount, an open port) breaks the stop and start of the VMs.

**Idea**
- One Terraform folder makes all Azure resources for the runner VMs from a short list of runners. Each VM prepares itself on the first boot: it mounts a separate data disk for the Docker images and caches, and installs Docker.
- Terraform also makes a narrow Azure identity that can only read, start, and stop these VMs. It prints the credentials and the runner entries to copy into the factory configuration.

**What the agent will do**
1. Add the Terraform files in `infra/terraform/azure-runners/` for the network, the firewall rules, the VMs, the disks, the public addresses, and the daily shutdown, so one command makes all resources.
2. Add a first-boot script in the same folder that mounts the data disk under the Docker folders, installs Docker, and allows many SSH sessions, so the factory can use Docker on the VM over SSH.
3. Add the custom role and the optional service account with a secret, so the factory can only read, start, and stop the VMs.
4. Add the outputs with the four Azure credentials and the runner entries for `factory.yaml`.
5. Add `README.md`, an example variables file, the provider lock file, a `.gitignore`, and an offline Terraform test in the folder.

**Result**
- Before: no way to make the runner VMs except by hand. After: `terraform apply` makes the VMs, and the operator copies the outputs into the factory settings.

**No change**
- The factory code, `factory.yaml` parsing, `compose.yaml`, the root `README.md`, and the docs. Other stories of the epic do these.

**Risks and assumptions**
- The agent image has no Terraform. The code step downloads a Terraform release to a temporary folder outside the repository to make the lock file and to run the checks.
- The VMs are Spot (cheap, Azure can take them back) by default; Azure stops them but keeps the disks.
- A change of the first-boot script does not rebuild an existing VM, so a change of it does not delete the OS disk by accident.
- The daily shutdown is on by default at 23:00 UTC as a safety net; the operator can turn it off.
- With Tailscale (a private network service), the factory host name is the runner name; with no Tailscale, it is the public IP.

## Goal

`infra/terraform/azure-runners/` makes all Azure resources for the on-demand runners of epic #11. The outputs give the values that the factory needs: the `AZURE_*` credentials and the runner entries with a `power` section.

## Current behavior

- The repository has no Terraform for runners. `infra/` has only the image builds, PostgreSQL, and Temporal files.
- A remote runner in `factory.yaml` is `host: ssh://user@host`. The operator makes the host by hand.

## Required behavior

- `terraform init -backend=false && terraform validate` passes in the folder.
- `terraform apply` with a `terraform.tfvars` from the example makes one VM for each key of `runners`, ready for docker over SSH as the user `runner`.
- The outputs give the credentials and a YAML text with the runner entries for `factory.yaml`.

## Requirements

Files and providers

- R1. All new files are in `infra/terraform/azure-runners/`. No other file of the repository changes.
- R2. `versions.tf` requires Terraform `>= 1.9` and the providers `hashicorp/azurerm` `~> 4.0` and `hashicorp/azuread` `~> 3.0`. The `azurerm` provider block has `features {}` and takes `subscription_id` from a variable.
- R3. `.terraform.lock.hcl` is committed. It has hashes for `linux_amd64`, `linux_arm64`, and `darwin_arm64` (`terraform providers lock -platform=...`).
- R4. `.gitignore` in the folder excludes `*.tfstate*`, `.terraform/`, and `terraform.tfvars`.
- R5. `terraform fmt -check -recursive` passes in the folder.

Variables (`variables.tf`)

- R6. Variables: `subscription_id` (string, required), `location` (string, default `westeurope`), `resource_group_name` (default `ai-factory-runners`), `name_prefix` (default `ai-factory`), `address_space` (default `10.42.0.0/16`), `subnet_prefix` (default `10.42.1.0/24`), `ssh_public_key` (string, required), `ssh_allowed_cidrs` (list of strings, default `[]`), `auto_shutdown_time` (string `HHMM` or `null`, default `"2300"`), `auto_shutdown_timezone` (default `UTC`), `tailscale_auth_key` (string, sensitive, default `null`), `create_service_principal` (bool, default `true`), `idle_minutes` (number, default `15`), `tags` (map of strings, default `{}`).
- R7. `runners` is `map(object({ size = string, spot = optional(bool, true), data_disk_gb = optional(number, 128), slots = optional(number, 1) }))`. A validation rejects a key that is not lower-case letters, digits, and `-`, and a `data_disk_gb` less than 32.
- R8. `auto_shutdown_time` has a validation: `null` or four digits `HHMM` with a valid hour and minute.

Network

- R9. One resource group, one virtual network, one subnet, and one network security group (NSG). The NSG is associated with the subnet.
- R10. The NSG has an explicit inbound rule `deny-all-inbound` (priority 4096, all protocols, all sources). This also blocks the Azure default rules that allow traffic from the virtual network and the load balancer.
- R11. When `ssh_allowed_cidrs` is not empty, the NSG has one inbound rule `allow-ssh` (priority 100, TCP 22, sources = `ssh_allowed_cidrs`). When it is empty, this rule does not exist.

VMs (one set for each key of `runners`)

- R12. A static public IP, SKU Standard, and a network interface in the subnet with this IP.
- R13. `azurerm_linux_virtual_machine` with the name `${name_prefix}-${key}`, the image Canonical `ubuntu-24_04-lts` `server` `latest`, `admin_username = "runner"`, only SSH key login with `ssh_public_key`, password login off.
- R14. The OS disk is `StandardSSD_LRS` with no `diff_disk_settings` (not ephemeral).
- R15. When `spot` is true: `priority = "Spot"`, `eviction_policy = "Deallocate"`, `max_bid_price = -1`. When `spot` is false: `priority = "Regular"` and no eviction policy.
- R16. A managed data disk `StandardSSD_LRS` with `data_disk_gb`, attached at LUN 0 with `caching = "ReadOnly"` or `"None"`. The disk is a separate resource, so it stays when the VM is replaced.
- R17. `custom_data` is the cloud-init file from `cloud-init.yaml.tftpl` through `templatefile`. The VM has `lifecycle { ignore_changes = [custom_data] }`.
- R18. When `auto_shutdown_time` is not `null`, each VM has an `azurerm_dev_test_global_vm_shutdown_schedule` with this time and time zone and no notification. When it is `null`, the schedule does not exist.

cloud-init (`cloud-init.yaml.tftpl`)

- R19. It waits for `/dev/disk/azure/scsi1/lun0` for not more than 10 minutes and fails with a clear message in the cloud-init log after that time.
- R20. It makes an ext4 file system on the disk only when `blkid` finds no file system, so a new boot keeps the data. It mounts the disk on `/mnt/data` through `/etc/fstab` by UUID with `nofail`.
- R21. It bind-mounts `/mnt/data/docker` on `/var/lib/docker` and `/mnt/data/containerd` on `/var/lib/containerd` through `/etc/fstab`, before it installs Docker.
- R22. It installs `docker-ce`, `docker-ce-cli`, `containerd.io`, `docker-buildx-plugin`, and `docker-compose-plugin` from the Docker apt repository (`https://download.docker.com/linux/ubuntu`, with the signed key file in `/etc/apt/keyrings/docker.asc`). It enables the `docker` service and adds `runner` to the group `docker`.
- R23. It writes `/etc/ssh/sshd_config.d/50-ai-factory.conf` with `MaxSessions 64` and `MaxStartups 64:30:128`, and restarts `ssh`.
- R24. When `tailscale_auth_key` is set, it installs Tailscale from the Tailscale apt repository and runs `tailscale up --auth-key=... --hostname=<key>`. When it is not set, the file has no Tailscale step.

Access

- R25. An `azurerm_role_definition` with the scope of the resource group and only these actions: `Microsoft.Compute/virtualMachines/read`, `Microsoft.Compute/virtualMachines/instanceView/read`, `Microsoft.Compute/virtualMachines/start/action`, `Microsoft.Compute/virtualMachines/deallocate/action`. No `data_actions`, no `not_actions`.
- R26. When `create_service_principal` is true: an `azuread_application`, an `azuread_service_principal`, an `azuread_application_password`, and an `azurerm_role_assignment` of the custom role to the service principal on the resource group. When it is false, none of these exist.

Outputs (`outputs.tf`)

- R27. Outputs `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_CLIENT_ID`, and `AZURE_CLIENT_SECRET`. `AZURE_CLIENT_SECRET` is `sensitive = true`. With no service principal, `AZURE_CLIENT_ID` and `AZURE_CLIENT_SECRET` are `null`.
- R28. Output `runners` is a map, one item for each key, with `name`, `vm`, `public_ip`, and `host`. Output `factory_runners_yaml` is a YAML list (`yamlencode`) with one entry for each key: `name = key`, `type = docker`, `host`, `slots`, `pull = always`, and `power = { provider = azure-vm, resourceGroup, vm, idleMinutes = idle_minutes }`.
- R29. `host` is `ssh://runner@<key>` when `tailscale_auth_key` is set, and `ssh://runner@<public IP>` when not.

Documents

- R30. `terraform.tfvars.example` has each variable with a comment that tells how to set it, and two example runners: one Spot and one regular.
- R31. `README.md` in the folder tells: the requirements (Terraform, `az login`, the Entra ID right to make an application), the steps (`init`, `apply`, read the outputs with `terraform output -raw AZURE_CLIENT_SECRET` and `terraform output -raw factory_runners_yaml`), the SSH `known_hosts` step (`ssh-keyscan`), why the state file is secret, why the OS disk is not ephemeral, why a public IP and not a NAT gateway, why both Docker folders are on the data disk, and that `terraform destroy` deletes the data disks.

## Design

```mermaid
flowchart LR
  TF[terraform apply] --> RG[Resource group]
  RG --> NET[VNet + subnet + NSG]
  RG --> VM[VM per runner]
  VM --> IP[Static public IP]
  VM --> DD[Data disk LUN 0]
  VM --> SD[Daily shutdown]
  VM --> CI[cloud-init: mount, Docker, sshd, Tailscale]
  RG --> ROLE[Custom role: read, start, deallocate]
  ROLE --> SP[Service principal + secret]
  TF --> OUT[Outputs: AZURE_* and factory.yaml entries]
```

Files:

| File | Content |
| --- | --- |
| `versions.tf` | Terraform and provider versions, provider blocks |
| `variables.tf` | All variables and validations |
| `main.tf` | Resource group, network, NSG |
| `vms.tf` | IP, NIC, VM, data disk, attachment, shutdown schedule (`for_each = var.runners`) |
| `access.tf` | Role definition, application, service principal, password, role assignment |
| `outputs.tf` | Outputs |
| `cloud-init.yaml.tftpl` | First-boot script |
| `tests/plan.tftest.hcl` | Offline test |
| `README.md`, `terraform.tfvars.example`, `.gitignore`, `.terraform.lock.hcl` | As in R3, R4, R30, R31 |

Decisions:

- The data disk is attached by `azurerm_virtual_machine_data_disk_attachment` after the VM starts. This is why cloud-init must wait for the disk (R19).
- One file system on `/mnt/data` with two bind mounts is simpler than two disks or two partitions. Docker 29 keeps the images in the containerd store, so `/var/lib/containerd` must be on the disk too.
- `ignore_changes = [custom_data]`: a change of `custom_data` makes Azure replace the VM. The operator can force a new VM with `terraform apply -replace`.
- The tenant ID comes from `data "azurerm_client_config"`. The subscription ID output is `var.subscription_id`.
- The role scope is the resource group only, so the factory cannot touch other resources of the subscription.
- The Tailscale auth key goes into `custom_data`, so it is in the state. The README tells to use a one-time key that expires.
- To get Terraform, the code step downloads a release zip of Terraform 1.12 from `releases.hashicorp.com`, checks it with the `SHA256SUMS` file, and unpacks it to a temporary folder outside the repository.

## Tests

- T1. In the folder: `terraform init -backend=false && terraform validate` passes (R1 to R29 compile).
- T2. `terraform fmt -check -recursive` passes (R5).
- T3. `tests/plan.tftest.hcl` runs with `terraform test` and no Azure access: `mock_provider "azurerm"` and `mock_provider "azuread"`, `command = plan`. Use `mock_resource` or `mock_data` defaults with valid Azure resource ID strings where the provider checks the ID format. Runs:
  - Two runners, one with `spot = false`: two VMs; the Spot VM has `priority = "Spot"` and `eviction_policy = "Deallocate"`; the other has `priority = "Regular"` (R15).
  - `ssh_allowed_cidrs = []`: no `allow-ssh` rule; with one CIDR: the rule exists with this source (R11).
  - `auto_shutdown_time = null`: no shutdown schedule; with `"2300"`: one for each VM (R18).
  - `create_service_principal = false`: no application and no role assignment (R26).
  - The role definition has exactly the four actions (R25).
  - The rendered `custom_data` contains `/var/lib/containerd`, `MaxSessions`, and no `tailscale` when the key is not set (R21, R23, R24).
  - An invalid runner key (`Build_1`) and `auto_shutdown_time = "2500"` fail the validation (`expect_failures`) (R7, R8).
- T4. `git diff --name-only master` shows only files in `infra/terraform/azure-runners/` (R1).
- T5. `.terraform.lock.hcl` has an `h1:` hash for each provider and the three platforms (R3).

If the mocked plan cannot pass because of a provider limit with mocks, the code step keeps T1, T2, T4, T5, keeps the runs that pass, and tells the reason in the PR text.

## Out of scope

- The `power` section in `apps/factory/src/config.ts` and `AzureVmProvider` (story `power-provider`).
- Start on demand and idle stop in the pool (story `pool-power`).
- The SSH key mount in `compose.yaml` and the root `README.md` (story `ssh-compose-docs`).
- The dashboard (story `power-dashboard`).
- `docs/DECISIONS.md` and `docs/ALTERNATIVES.md` (story `power-provider`).
- A remote Terraform backend, AWS EC2, a CI job for Terraform (CI is in `.github/workflows/`, which agents cannot change).
