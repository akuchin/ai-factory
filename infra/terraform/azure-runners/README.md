# Azure runner VMs

This folder makes all Azure resources for the on-demand runners of AI Factory: a network, one VM for each key of `runners`, the disks, a narrow access role, and an optional service principal.

## Requirements

- Terraform 1.9 or later.
- `az login` with access to the subscription.
- The Entra ID right to make an application (only when `create_service_principal = true`).

## Steps

```sh
cp terraform.tfvars.example terraform.tfvars   # edit the values
terraform init
terraform apply
terraform output -raw AZURE_CLIENT_SECRET
terraform output -raw factory_runners_yaml
```

Copy `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_CLIENT_ID`, and `AZURE_CLIENT_SECRET` into the factory environment. Copy the YAML text into the `runners` list of `factory.yaml`.

Add the host key of each VM to the `known_hosts` file of the factory (a host with a public IP, or the Tailscale name):

```sh
ssh-keyscan -H <public-ip> >> known_hosts
```

## Notes

- The state file is secret. It has the client secret of the service principal and the Tailscale auth key (the key is in `custom_data`). Do not commit it. Use a one-time Tailscale key that expires.
- The OS disk is not ephemeral. An ephemeral disk is lost when Azure deallocates the VM, and the factory stops and starts the VMs.
- Each VM has a public IP and no NAT gateway. A NAT gateway costs more, and the NSG blocks all inbound traffic. Open port 22 with `ssh_allowed_cidrs`, or use Tailscale.
- One data disk holds `/var/lib/docker` and `/var/lib/containerd` (bind mounts from `/mnt/data`). Docker keeps the images in the containerd store, so both folders must be on the disk.
- A change of `cloud-init.yaml.tftpl` does not rebuild an existing VM. To rebuild a VM, run `terraform apply -replace='azurerm_linux_virtual_machine.runner["<key>"]'`. The data disk stays.
- Spot VMs are cheap, but Azure can take them back. Azure stops them and keeps the disks.
- `terraform destroy` deletes the data disks and all images and caches on them.

## Tests

```sh
terraform init -backend=false
terraform validate
terraform fmt -check -recursive
terraform test
```

`terraform test` runs offline with mock providers.
