mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "111122223333" }
  }
  mock_data "aws_partition" {
    defaults = { partition = "aws" }
  }
  mock_data "aws_ec2_instance_type" {
    defaults = {
      ebs_nvme_support        = "required"
      supported_architectures = ["x86_64"]
    }
  }
  mock_data "aws_ssm_parameter" {
    defaults = { insecure_value = "ami-0123456789abcdef0" }
  }
  mock_resource "aws_ebs_volume" {
    defaults = { id = "vol-0aaaabbbbccccdddd" }
  }
  mock_resource "aws_instance" {
    defaults = { id = "i-0123456789abcdef0" }
  }
  mock_resource "aws_eip" {
    defaults = { public_ip = "203.0.113.20" }
  }
  mock_resource "aws_iam_policy" {
    defaults = { arn = "arn:aws:iam::111122223333:policy/p" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::111122223333:role/r" }
  }
}

# terraform test also reads terraform.tfvars. These values make the tests independent of it.
variables {
  create_object_store    = false
  region                 = "eu-central-1"
  availability_zone      = "eu-central-1a"
  auto_shutdown_time     = "2305"
  auto_shutdown_timezone = "UTC"
  ssh_allowed_cidrs      = []
  create_factory_user    = true
  tailscale_auth_key     = null
  ssh_public_key         = "ssh-ed25519 AAAATEST factory"
  runners = {
    build-1 = { size = "m7i.xlarge", slots = 2 }
  }
}

run "defaults" {
  command = apply

  assert {
    condition     = length(aws_vpc_security_group_ingress_rule.ssh) == 0
    error_message = "With no ssh_allowed_cidrs, no inbound rule may exist."
  }
  assert {
    condition = jsondecode(aws_iam_policy.runner_power.policy).Statement == [
      { Sid = "Read", Effect = "Allow", Action = ["ec2:DescribeInstances"], Resource = ["*"] },
      {
        Sid      = "Power"
        Effect   = "Allow"
        Action   = ["ec2:StartInstances", "ec2:StopInstances"]
        Resource = ["arn:aws:ec2:eu-central-1:111122223333:instance/i-0123456789abcdef0"]
      },
    ]
    error_message = "The factory may only read all VMs, and start and stop its own VMs."
  }
  assert {
    condition = (
      aws_instance.runner["build-1"].metadata_options[0].http_tokens == "required"
      && aws_instance.runner["build-1"].metadata_options[0].http_put_response_hop_limit == 1
    )
    error_message = "A container must not reach the metadata of the VM."
  }
  assert {
    condition     = aws_scheduler_schedule.shutdown["daily"].schedule_expression == "cron(5 23 * * ? *)"
    error_message = "2305 must be 23:05."
  }
  assert {
    condition     = jsondecode(aws_scheduler_schedule.shutdown["daily"].target[0].input).InstanceIds == ["i-0123456789abcdef0"]
    error_message = "The shutdown must stop the VMs."
  }
  assert {
    condition = yamldecode(output.factory_runners_yaml)[0] == {
      name  = "build-1"
      type  = "docker"
      host  = "ssh://runner@203.0.113.20"
      slots = 2
      pull  = "always"
      power = {
        provider    = "aws-ec2"
        region      = "eu-central-1"
        instanceId  = "i-0123456789abcdef0"
        idleMinutes = 15
      }
    }
    error_message = "Wrong runner entry for factory.yaml."
  }
  assert {
    condition = (
      can(yamldecode(aws_instance.runner["build-1"].user_data))
      && yamldecode(aws_instance.runner["build-1"].user_data).users[0].ssh_authorized_keys == ["ssh-ed25519 AAAATEST factory"]
      && strcontains(aws_instance.runner["build-1"].user_data, "nvme-Amazon_Elastic_Block_Store_vol0aaaabbbbccccdddd\n")
      && strcontains(aws_instance.runner["build-1"].user_data, "PasswordAuthentication no")
      && !strcontains(lower(aws_instance.runner["build-1"].user_data), "tailscale")
    )
    error_message = "cloud-init must be YAML with the key of the factory, the data disk, no password login, and no Tailscale."
  }
}

run "tailscale" {
  command = apply

  variables {
    tailscale_auth_key = "tskey-test"
  }

  assert {
    condition     = length(aws_eip.runner) == 0 && output.runners["build-1"].host == "ssh://runner@build-1"
    error_message = "With Tailscale, the host is the Tailscale name, with no Elastic IP."
  }
  assert {
    condition     = nonsensitive(strcontains(aws_instance.runner["build-1"].user_data, "--auth-key=tskey-test --hostname=build-1"))
    error_message = "cloud-init must join Tailscale."
  }
}

run "ssh_rule" {
  command = plan

  variables {
    ssh_allowed_cidrs = ["203.0.113.10/32"]
  }

  assert {
    condition = (
      [for r in aws_vpc_security_group_ingress_rule.ssh : "${r.cidr_ipv4} ${r.from_port}-${r.to_port}"]
      == ["203.0.113.10/32 22-22"]
    )
    error_message = "Only the CIDR may open port 22."
  }
}

run "graviton" {
  command = plan

  override_data {
    target = data.aws_ec2_instance_type.runner
    values = { ebs_nvme_support = "required", supported_architectures = ["arm64"] }
  }

  assert {
    condition     = strcontains(data.aws_ssm_parameter.ubuntu["build-1"].name, "/arm64/")
    error_message = "A Graviton size needs an arm64 image."
  }
}

run "not_nitro" {
  command = plan

  override_data {
    target = data.aws_ec2_instance_type.runner
    values = { ebs_nvme_support = "unsupported", supported_architectures = ["x86_64"] }
  }

  expect_failures = [aws_instance.runner]
}

run "optional_parts_off" {
  command = plan

  variables {
    auto_shutdown_time  = null
    create_factory_user = false
  }

  assert {
    condition     = length(aws_scheduler_schedule.shutdown) == 0 && length(aws_iam_role.shutdown) == 0 && length(aws_iam_user.factory) == 0
    error_message = "No schedule, role, or user expected."
  }
}

run "no_runners" {
  command = plan

  variables {
    runners = {}
  }

  assert {
    condition     = length(jsondecode(aws_iam_policy.runner_power.policy).Statement) == 1 && length(aws_scheduler_schedule.shutdown) == 0
    error_message = "With no runners, the policy only reads, and there is no schedule."
  }
}

run "invalid_input" {
  command = plan

  variables {
    availability_zone  = "us-east-1a"
    auto_shutdown_time = "2500"
    runners            = { Build_1 = { size = "m7i.xlarge" } }
  }

  expect_failures = [var.availability_zone, var.auto_shutdown_time, var.runners]
}
