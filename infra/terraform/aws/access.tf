locals {
  instance_arns = [
    for k in sort(keys(var.runners)) :
    "arn:${data.aws_partition.current.partition}:ec2:${var.region}:${data.aws_caller_identity.current.account_id}:instance/${aws_instance.runner[k].id}"
  ]

  factory_policy = {
    Version = "2012-10-17"
    Statement = concat(
      [{
        Sid    = "Read"
        Effect = "Allow"
        Action = ["ec2:DescribeInstances"]
        # AWS has no limit to one VM for this action.
        Resource = ["*"]
      }],
      length(var.runners) == 0 ? [] : [{
        Sid      = "Power"
        Effect   = "Allow"
        Action   = ["ec2:StartInstances", "ec2:StopInstances"]
        Resource = local.instance_arns
      }],
    )
  }
}

resource "aws_iam_policy" "runner_power" {
  name        = "${var.name_prefix}-runner-power"
  description = "Read, start, and stop the runner VMs of AI Factory."
  policy      = jsonencode(local.factory_policy)
}

resource "aws_iam_user" "factory" {
  count = var.create_factory_user ? 1 : 0
  name  = "${var.name_prefix}-factory"
  # The access key is not in Terraform, and it would block the delete of the user.
  force_destroy = true
}

resource "aws_iam_user_policy_attachment" "factory" {
  count      = var.create_factory_user ? 1 : 0
  user       = aws_iam_user.factory[0].name
  policy_arn = aws_iam_policy.runner_power.arn
}
