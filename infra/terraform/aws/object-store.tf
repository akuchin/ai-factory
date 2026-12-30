resource "aws_s3_bucket" "object_store" {
  count  = var.create_object_store ? 1 : 0
  bucket = coalesce(var.bucket_name, "${var.name_prefix}-${substr(sha1(data.aws_caller_identity.current.account_id), 0, 10)}")

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_public_access_block" "object_store" {
  count                   = var.create_object_store ? 1 : 0
  bucket                  = aws_s3_bucket.object_store[0].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_policy" "object_store" {
  count  = var.create_object_store ? 1 : 0
  bucket = aws_s3_bucket.object_store[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "HttpsOnly"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = [aws_s3_bucket.object_store[0].arn, "${aws_s3_bucket.object_store[0].arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })

  # S3 refuses two changes of the access of one bucket at the same time.
  depends_on = [aws_s3_bucket_public_access_block.object_store]
}

# The bucket also has the task branches (branches/) and the screenshots (screenshots/).
# A rule with no prefix deletes the branches of open tasks.
resource "aws_s3_bucket_lifecycle_configuration" "object_store" {
  count  = var.create_object_store ? 1 : 0
  bucket = aws_s3_bucket.object_store[0].id

  rule {
    id     = "run-logs"
    status = "Enabled"

    filter {
      prefix = "runs/"
    }

    transition {
      days          = var.log_cool_after_days
      storage_class = "STANDARD_IA"
    }

    expiration {
      days = var.log_delete_after_days
    }
  }
}

resource "aws_iam_policy" "object_store" {
  count       = var.create_object_store ? 1 : 0
  name        = "${var.name_prefix}-object-store"
  description = "Read, write, list, and delete the objects of the AI Factory object store."
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "List"
        Effect = "Allow"
        Action = ["s3:ListBucket"]
        # No condition on the prefix: without this right, S3 gives "access denied" for a missing object.
        Resource = [aws_s3_bucket.object_store[0].arn]
      },
      {
        Sid      = "Objects"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
        Resource = ["${aws_s3_bucket.object_store[0].arn}/*"]
      },
    ]
  })
}

resource "aws_iam_user_policy_attachment" "object_store" {
  count      = var.create_object_store && var.create_factory_user ? 1 : 0
  user       = aws_iam_user.factory[0].name
  policy_arn = aws_iam_policy.object_store[0].arn
}
