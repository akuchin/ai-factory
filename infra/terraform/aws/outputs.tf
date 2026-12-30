locals {
  hosts = {
    for k, r in var.runners : k => local.use_tailscale ? "ssh://runner@${k}" : "ssh://runner@${aws_eip.runner[k].public_ip}"
  }
}

output "factory_user" {
  value       = one(aws_iam_user.factory[*].name)
  description = "The IAM user of the factory. Make its access key with the AWS CLI (see README.md)."
}

output "factory_policy_arn" {
  value = aws_iam_policy.runner_power.arn
}

output "runners" {
  value = {
    for k, r in var.runners : k => {
      name        = k
      instance_id = aws_instance.runner[k].id
      host        = local.hosts[k]
    }
  }
}

output "factory_runners_yaml" {
  value = yamlencode([
    for k, r in var.runners : {
      name  = k
      type  = "docker"
      host  = local.hosts[k]
      slots = r.slots
      pull  = "always"
      power = {
        provider    = "aws-ec2"
        region      = var.region
        instanceId  = aws_instance.runner[k].id
        idleMinutes = var.idle_minutes
      }
    }
  ])
}

output "factory_object_store_policy_arn" {
  value = one(aws_iam_policy.object_store[*].arn)
}

output "factory_storage_yaml" {
  value = var.create_object_store ? yamlencode({
    storage = {
      type = "s3"
      s3 = {
        bucket = aws_s3_bucket.object_store[0].bucket
        region = var.region
      }
    }
  }) : null
}
