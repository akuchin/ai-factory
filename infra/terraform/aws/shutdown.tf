locals {
  shutdown = var.auto_shutdown_time != null && length(var.runners) > 0 ? {
    daily = "cron(${tonumber(substr(var.auto_shutdown_time, 2, 2))} ${tonumber(substr(var.auto_shutdown_time, 0, 2))} * * ? *)"
  } : {}
}

resource "aws_iam_role" "shutdown" {
  for_each = local.shutdown
  name     = "${var.name_prefix}-runner-shutdown"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "scheduler.amazonaws.com" }
      Condition = { StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id } }
    }]
  })
}

resource "aws_iam_role_policy" "shutdown" {
  for_each = local.shutdown
  name     = "stop-runners"
  role     = aws_iam_role.shutdown[each.key].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["ec2:StopInstances"]
      Resource = local.instance_arns
    }]
  })
}

resource "aws_scheduler_schedule" "shutdown" {
  for_each                     = local.shutdown
  name                         = "${var.name_prefix}-runner-shutdown"
  schedule_expression          = each.value
  schedule_expression_timezone = var.auto_shutdown_timezone

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = "arn:${data.aws_partition.current.partition}:scheduler:::aws-sdk:ec2:stopInstances"
    role_arn = aws_iam_role.shutdown[each.key].arn
    input    = jsonencode({ InstanceIds = [for k in sort(keys(var.runners)) : aws_instance.runner[k].id] })
  }

  depends_on = [aws_iam_role_policy.shutdown]
}
