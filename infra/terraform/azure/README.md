# Azure infrastructure

This folder makes all Azure resources of AI Factory: a network, one VM for each key of `runners`, the disks, a narrow access role, the login of the factory (a managed identity with a federated credential), and, if you want it, the Blob container of the object store. The VM, its network interface, public IP, data disk, and daily shutdown come from the Azure Verified Module [`Azure/avm-res-compute-virtualmachine/azurerm`](https://registry.terraform.io/modules/Azure/avm-res-compute-virtualmachine/azurerm/0.21.0).

## Requirements

- Terraform 1.10 or later.
- `az login` as Owner of the subscription (custom role and role assignment). No Entra ID right is necessary.
- `openssl` and `xxd` for `federation-key.sh`.

## Steps

```sh
./federation-key.sh                            # ~/.ai-factory/azure/federation.key and federation-jwks.json
cp terraform.tfvars.example terraform.tfvars   # edit the values
terraform init
terraform apply
terraform output
terraform output -raw factory_runners_yaml
terraform output -raw factory_storage_yaml     # only with create_object_store = true
```

Copy the `AZURE_*` outputs into the factory environment. Copy the first YAML text into the `runners` list of `factory.yaml`, and the second one into the file as the key `storage`. A new role assignment can take some minutes. Until then, the factory does not start with this store, and its log tells the reason.

Add the host key of each VM to the `known_hosts` file of the factory (a host with a public IP, or the Tailscale name):

```sh
ssh-keyscan -H <public-ip> >> known_hosts
```

## Runners and object store

- `runners` has one key for each VM. To add a VM, add a key and run `terraform apply`. To remove a VM, remove its key: this also deletes its data disk.
- `create_object_store = true` makes one [object store](../../../docs/CONFIGURATION.md#object-store) for the factory. All runners use the same one, and a change of `runners` does not change it. The default is `false`.
- For the object store only, set `runners = {}`.

The object store has its own resource group (`ai-factory-storage`). The container has the run logs (`runs/`), the task branches (`branches/`), and the screenshots (`screenshots/`). The lifecycle rule applies only to `runs/`: a log moves to the cool tier after `log_cool_after_days` (30) and is deleted after `log_delete_after_days` (365).

Do not add a rule for the full container: it deletes the branches of open tasks. A storage account has only one lifecycle policy: make other rules here, not in the portal.

The account has no login with an account key and no public access. To see the files in Azure Storage Explorer, sign in with Entra ID. Your user needs the role "Storage Blob Data Reader" on the container. The account has no soft delete: you cannot restore a deleted file.

## Login of the factory

The factory runs outside Azure. In a company tenant, a user often cannot make a service principal with a secret. So the factory logs in as the managed identity `ai-factory-factory`:

1. The factory signs a JWT (RS256, 5 minutes) with `~/.ai-factory/azure/federation.key`. The issuer is `AZURE_FEDERATION_ISSUER` and the subject is `ai-factory`.
2. Entra ID reads `/.well-known/openid-configuration` and `/.well-known/jwks.json` from the static website of the storage account `aifoidc...`, and checks the signature.
3. The federated credential of the identity trusts this issuer and subject. Entra ID gives an access token of the identity. The identity has only the role `runner-power` on the resource group of the VMs and, with an object store, the role "Storage Blob Data Contributor" on its container.

The private key never leaves the host. To change the key, remove the two files, run `./federation-key.sh` again, and run `terraform apply`. A new issuer or JWKS can take a few minutes before Entra ID accepts it (`AADSTS50166`).

## Notes

- The state file is secret. It has the Tailscale auth key (the key is in `custom_data`). Do not commit it. Use a one-time Tailscale key that expires.
- The OS disk is not ephemeral. An ephemeral disk is lost when Azure deallocates the VM, and the factory stops and starts the VMs.
- Each VM has a public IP and no NAT gateway. A NAT gateway costs more, and the NSG blocks all inbound traffic. Open port 22 with `ssh_allowed_cidrs`, or use Tailscale. Behind a NAT with a changing IPv4 address, `["0.0.0.0/0"]` is possible: SSH accepts only the key of the user `runner`, fail2ban bans an address for 1 hour after 5 failed logins, and `unattended-upgrades` installs the security updates.
- One data disk holds `/var/lib/docker` and `/var/lib/containerd` (bind mounts from `/mnt/data`). Docker keeps the images in the containerd store, so both folders must be on the disk.
- A change of `cloud-init.yaml.tftpl` or of `tailscale_auth_key` replaces all VMs: the module has no `ignore_changes` for `custom_data`. Read the plan before `apply`. The data disks stay.
- The VMs are regular, not Spot. Azure had no Spot capacity for `Standard_D4s_v5` and `Standard_D4as_v5` in `westeurope`.
- The provider registers no resource providers itself (`resource_provider_registrations = "none"`). It registers only the providers in `resource_providers_to_register`. Reason: on a new subscription, some resource providers stay in the state "Registering", and they block `terraform plan`.
- The module telemetry is off (`enable_telemetry = false`), and so is encryption at host: it needs the `EncryptionAtHost` feature on the subscription.
- A bigger `data_disk_gb` grows the disk in place, but not the file system. Run `sudo resize2fs /dev/disk/azure/scsi1/lun0` on the VM after `apply`. A smaller value is not possible.
- `terraform destroy` deletes the data disks and all images and caches on them.
- With an object store, `terraform destroy` and `create_object_store = false` stop with an error: the storage account and the container have `prevent_destroy`. To delete all VMs and keep the store, set `runners = {}` and run `terraform apply`. To delete the store, remove `prevent_destroy` first.

## Tests

```sh
terraform init -backend=false
terraform validate
terraform fmt -check -recursive
terraform test
```

`terraform test` runs offline with mock providers.
