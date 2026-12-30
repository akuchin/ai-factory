# AWS infrastructure

This folder makes all AWS resources of AI Factory: a network, one EC2 instance for each key of `runners`, the disks, a daily shutdown, an IAM user for the factory with narrow policies, and, if you want it, the S3 bucket of the object store.

## Requirements

- Terraform 1.10 or later.
- An AWS login for Terraform with rights for EC2, VPC, IAM, S3, SSM (read), and EventBridge Scheduler.
- The AWS CLI, for the access key of the factory.

## Steps

```sh
cp terraform.tfvars.example terraform.tfvars   # edit the values
terraform init
terraform apply
terraform output -raw factory_runners_yaml
terraform output -raw factory_storage_yaml      # only with create_object_store = true
aws iam create-access-key --user-name "$(terraform output -raw factory_user)"
```

Copy the first YAML text into the `runners` list of `factory.yaml`, and the second one into the file as the key `storage`. Put the access key into the factory environment as `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. AWS shows the secret only one time.

Wait until cloud-init ends on each VM (some minutes after `apply`). Then add the host key to the `known_hosts` file of the factory (the Elastic IP, or the Tailscale name):

```sh
ssh runner@<host> cloud-init status --wait
ssh-keyscan -H <host> >> ~/.ai-factory/ssh/known_hosts
```

## Runners and object store

- `runners` has one key for each VM. To add a VM, add a key and run `terraform apply`. To remove a VM, remove its key: this also deletes its data disk.
- `create_object_store = true` makes one [object store](../../../docs/CONFIGURATION.md#object-store) for the factory. All runners use the same one, and a change of `runners` does not change it. The default is `false`.
- For the object store only, set `runners = {}`.

The bucket has the run logs (`runs/`), the task branches (`branches/`), and the screenshots (`screenshots/`). The lifecycle rule applies only to `runs/`: a log moves to Standard-IA after `log_cool_after_days` (30) and is deleted after `log_delete_after_days` (365). S3 does not move a log that is smaller than 128 KB.

Do not add a rule for the full bucket: it deletes the branches of open tasks. A bucket has only one lifecycle configuration: make other rules here, not in the console.

The bucket has no public access and refuses HTTP. S3 encrypts the objects with its own keys (SSE-S3). The bucket keeps no old versions: you cannot restore a deleted object.

## Login of the factory

The policy `ai-factory-runner-power` permits `ec2:DescribeInstances` on all instances (AWS has no smaller limit for this action), and `ec2:StartInstances` and `ec2:StopInstances` only on the VMs of this folder. The policy `ai-factory-object-store` permits to list the bucket of the object store, and to read, write, and delete its objects.

- The access key is not in the Terraform state. To change it, make a new key, restart the factory with it, and delete the old key with `aws iam delete-access-key`.
- The factory uses the default login chain of the AWS SDK. If it runs in AWS with a role, set `create_factory_user = false`, attach the policies of the outputs `factory_policy_arn` and `factory_object_store_policy_arn` to the role, and set no access key.

## Notes

- The state file is secret. It has the Tailscale auth key (the key is in the user data). Do not commit it. Use a one-time Tailscale key that expires.
- A stopped VM costs its disks and its Elastic IP. With Tailscale, there is no Elastic IP: the VM gets a new public IP at each start, and the factory uses the Tailscale name.
- Each VM has a public IP and no NAT gateway. A NAT gateway costs more, and the security group blocks all inbound traffic. Open port 22 with `ssh_allowed_cidrs`, or use Tailscale. Behind a NAT with a changing IPv4 address, `["0.0.0.0/0"]` is possible: SSH accepts only the key of the user `runner`, fail2ban bans an address for 1 hour after 5 failed logins, and `unattended-upgrades` installs the security updates.
- One data disk holds `/var/lib/docker` and `/var/lib/containerd` (bind mounts from `/mnt/data`). Docker keeps the images in the containerd store, so both folders must be on the disk.
- A change of `cloud-init.yaml.tftpl`, `ssh_public_key`, or `tailscale_auth_key` replaces all VMs. The new VMs have new instance IDs and host keys: copy the YAML text and the host keys again. Read the plan before `apply`. The data disks stay.
- A new Ubuntu image does not replace the VMs.
- The VMs have no IAM role. The metadata service needs a token and permits one network hop, so a container on a Docker bridge cannot read the user data.
- The disks use the default EBS key of the account. If this is a customer managed KMS key, the user of the factory also needs `kms:CreateGrant` on it. If not, the VM does not start.
- The VMs are On-Demand, not Spot.
- A bigger `data_disk_gb` grows the disk in place, but not the file system. Run `sudo resize2fs "$(findmnt -no SOURCE /mnt/data)"` on the VM after `apply`. A smaller value is not possible.
- `terraform destroy` deletes the data disks and all images and caches on them. It also deletes the access keys of the factory user.
- With an object store, `terraform destroy` and `create_object_store = false` stop with an error: the bucket has `prevent_destroy`. To delete all VMs and keep the bucket, set `runners = {}` and run `terraform apply`. To delete the bucket, empty it and remove `prevent_destroy` first.

## Tests

```sh
terraform init -backend=false
terraform validate
terraform fmt -check -recursive
terraform test
```

`terraform test` runs offline with a mock provider.
