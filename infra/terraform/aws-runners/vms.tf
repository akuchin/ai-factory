locals {
  use_tailscale = nonsensitive(var.tailscale_auth_key != null)
  arch = {
    for k, t in data.aws_ec2_instance_type.runner : k => contains(t.supported_architectures, "arm64") ? "arm64" : "amd64"
  }
}

data "aws_ec2_instance_type" "runner" {
  for_each      = var.runners
  instance_type = each.value.size
}

data "aws_ssm_parameter" "ubuntu" {
  for_each = var.runners
  name     = "/aws/service/canonical/ubuntu/server/24.04/stable/current/${local.arch[each.key]}/hvm/ebs-gp3/ami-id"
}

resource "aws_ebs_volume" "data" {
  for_each          = var.runners
  availability_zone = var.availability_zone
  type              = "gp3"
  size              = each.value.data_disk_gb
  encrypted         = true
  tags              = { Name = "${var.name_prefix}-${each.key}-data" }
}

resource "aws_instance" "runner" {
  for_each               = var.runners
  ami                    = data.aws_ssm_parameter.ubuntu[each.key].insecure_value
  instance_type          = each.value.size
  subnet_id              = aws_subnet.this.id
  vpc_security_group_ids = [aws_security_group.this.id]
  tags                   = { Name = "${var.name_prefix}-${each.key}" }

  # "sudo poweroff" on the VM must not delete it.
  instance_initiated_shutdown_behavior = "stop"

  # cloud-init runs only at the first boot, so a change of the template replaces the VM. The data disk stays.
  user_data_replace_on_change = true
  user_data = templatefile("${path.module}/cloud-init.yaml.tftpl", {
    runner_name        = each.key
    ssh_public_key     = trimspace(var.ssh_public_key)
    data_volume_id     = replace(aws_ebs_volume.data[each.key].id, "-", "")
    tailscale_auth_key = var.tailscale_auth_key
  })

  # The user data can have the Tailscale key. With one hop, a container on a Docker bridge gets no answer.
  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }

  root_block_device {
    volume_type = "gp3"
    volume_size = 30
    encrypted   = true
  }

  lifecycle {
    # A new Ubuntu image must not replace the VMs.
    ignore_changes = [ami]

    precondition {
      condition     = data.aws_ec2_instance_type.runner[each.key].ebs_nvme_support == "required"
      error_message = "The size must be a Nitro type (for example m7i.xlarge): cloud-init finds the data disk by its NVMe name."
    }
  }

  depends_on = [aws_route_table_association.this, aws_vpc_security_group_egress_rule.all]
}

resource "aws_volume_attachment" "data" {
  for_each                       = var.runners
  device_name                    = "/dev/sdf"
  volume_id                      = aws_ebs_volume.data[each.key].id
  instance_id                    = aws_instance.runner[each.key].id
  stop_instance_before_detaching = true
}

# The automatic public IP changes at each start. With Tailscale, the factory does not use it.
resource "aws_eip" "runner" {
  for_each = local.use_tailscale ? {} : var.runners
  domain   = "vpc"
  instance = aws_instance.runner[each.key].id
  tags     = { Name = "${var.name_prefix}-${each.key}-ip" }

  depends_on = [aws_internet_gateway.this]
}
