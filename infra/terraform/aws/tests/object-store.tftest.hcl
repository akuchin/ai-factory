mock_provider "aws" {
  override_during = plan

  mock_data "aws_caller_identity" {
    defaults = { account_id = "111122223333" }
  }
  mock_resource "aws_s3_bucket" {
    defaults = {
      id  = "example-factory"
      arn = "arn:aws:s3:::example-factory"
    }
  }
  mock_data "aws_partition" {
    defaults = { partition = "aws" }
  }
  mock_resource "aws_iam_policy" {
    defaults = { arn = "arn:aws:iam::111122223333:policy/p" }
  }
}

# terraform test also reads terraform.tfvars. These values make the tests independent of it.
variables {
  region                = "eu-central-1"
  availability_zone     = "eu-central-1a"
  name_prefix           = "example"
  ssh_public_key        = "ssh-ed25519 AAAATEST factory"
  create_factory_user   = true
  create_object_store   = true
  runners               = {}
  bucket_name           = "example-factory"
  log_cool_after_days   = 30
  log_delete_after_days = 365
}

# When this check fails, Terraform 1.12 can crash while it prints the error. The cause is then a wrong rule in object-store.tf.
run "lifecycle_rules_expire_only_the_run_logs" {
  command = plan

  assert {
    condition = alltrue([
      for r in aws_s3_bucket_lifecycle_configuration.object_store[0].rule :
      try(startswith(r.filter[0].prefix, "runs/"), false)
    ])
    error_message = "Each rule must have a prefix in runs/: the bucket also has the task branches."
  }
}

run "factory_has_access_to_the_objects_only" {
  command = plan

  assert {
    condition = {
      for s in jsondecode(aws_iam_policy.object_store[0].policy).Statement : s.Sid => [s.Effect, s.Action, s.Resource, try(s.Condition, null)]
      } == {
      List    = ["Allow", ["s3:ListBucket"], ["arn:aws:s3:::example-factory"], null]
      Objects = ["Allow", ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], ["arn:aws:s3:::example-factory/*"], null]
    }
    error_message = "The factory may only list this bucket, and read, write, and delete its objects."
  }
  assert {
    condition     = [for a in aws_iam_user_policy_attachment.object_store : a.user] == ["example-factory"]
    error_message = "The user of the factory must get the policy."
  }
}

run "no_public_access_and_https_only" {
  command = plan

  assert {
    condition = (
      aws_s3_bucket_public_access_block.object_store[0].block_public_acls
      && aws_s3_bucket_public_access_block.object_store[0].block_public_policy
      && aws_s3_bucket_public_access_block.object_store[0].ignore_public_acls
      && aws_s3_bucket_public_access_block.object_store[0].restrict_public_buckets
    )
    error_message = "The run logs and the screenshots must stay private."
  }
  assert {
    condition = anytrue([
      for s in jsondecode(aws_s3_bucket_policy.object_store[0].policy).Statement :
      s.Effect == "Deny" && s.Principal == "*" && s.Action == "s3:*" && try(s.Condition.Bool["aws:SecureTransport"], "") == "false"
      && toset(s.Resource) == toset(["arn:aws:s3:::example-factory", "arn:aws:s3:::example-factory/*"])
    ])
    error_message = "The bucket must refuse HTTP."
  }
}

run "role_in_place_of_a_user" {
  command = plan

  variables {
    create_factory_user = false
  }

  assert {
    condition     = length(aws_iam_user_policy_attachment.object_store) == 0
    error_message = "With no user, no attachment may exist."
  }
}

run "delete_before_cool" {
  command = plan

  variables {
    log_delete_after_days = 30
  }

  expect_failures = [var.log_delete_after_days]
}

run "cool_before_the_minimum_of_s3" {
  command = plan

  variables {
    log_cool_after_days = 29
  }

  expect_failures = [var.log_cool_after_days]
}

run "off_by_default" {
  command = plan

  variables {
    create_object_store = null
  }

  assert {
    condition     = length(aws_s3_bucket.object_store) == 0 && length(aws_iam_user_policy_attachment.object_store) == 0
    error_message = "A runner setup with no object store must stay as it is."
  }
}
