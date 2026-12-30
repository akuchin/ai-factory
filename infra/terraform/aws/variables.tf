variable "region" {
  type    = string
  default = "eu-central-1"
}

variable "availability_zone" {
  type        = string
  default     = "eu-central-1a"
  description = "Zone of all VMs and data disks. A change deletes the data disks."

  validation {
    condition     = startswith(var.availability_zone, var.region)
    error_message = "availability_zone must be a zone of region."
  }
}

variable "name_prefix" {
  type    = string
  default = "ai-factory"
}

variable "address_space" {
  type    = string
  default = "10.43.0.0/16"
}

variable "subnet_prefix" {
  type    = string
  default = "10.43.1.0/24"
}

variable "ssh_public_key" {
  type        = string
  description = "Public key of the factory. It is the login key of the user runner."
}

variable "ssh_allowed_cidrs" {
  type        = list(string)
  default     = []
  description = "Sources that may open port 22. Empty: no SSH rule (use Tailscale)."
}

variable "create_factory_user" {
  type        = bool
  default     = true
  description = "Make an IAM user for the factory. False: attach the policy factory_policy_arn to your own user or role."
}

variable "auto_shutdown_time" {
  type        = string
  default     = "2300"
  description = "Daily shutdown of all VMs as HHMM, or null for no shutdown."

  validation {
    condition     = var.auto_shutdown_time == null || can(regex("^([01][0-9]|2[0-3])[0-5][0-9]$", var.auto_shutdown_time))
    error_message = "auto_shutdown_time must be null or HHMM with a valid hour and minute."
  }
}

variable "auto_shutdown_timezone" {
  type    = string
  default = "UTC"
}

variable "tailscale_auth_key" {
  type      = string
  default   = null
  sensitive = true
}

variable "idle_minutes" {
  type    = number
  default = 15
}

variable "tags" {
  type    = map(string)
  default = {}
}

variable "runners" {
  type = map(object({
    size         = string
    data_disk_gb = optional(number, 128)
    slots        = optional(number, 1)
  }))
  default = {}

  validation {
    condition     = alltrue([for k in keys(var.runners) : can(regex("^[a-z0-9-]+$", k))])
    error_message = "A runner key may have only lower-case letters, digits, and -."
  }

  validation {
    condition     = alltrue([for r in values(var.runners) : r.data_disk_gb >= 32])
    error_message = "data_disk_gb must be 32 or more."
  }
}

variable "create_object_store" {
  type        = bool
  default     = false
  nullable    = false
  description = "Make the object store of the factory. All runners use the same one."
}

variable "bucket_name" {
  type        = string
  default     = null
  description = "Global name of the bucket, or null for a name from the account ID."

  validation {
    condition     = var.bucket_name == null || can(regex("^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$", var.bucket_name))
    error_message = "bucket_name must be null or 3 to 63 lower-case letters, digits, and -, with no - at the start or the end."
  }
}

variable "log_cool_after_days" {
  type        = number
  default     = 30
  description = "Days until a run log moves to the class Standard-IA."

  validation {
    condition     = var.log_cool_after_days >= 30
    error_message = "log_cool_after_days must be 30 or more: S3 does not move an object to Standard-IA before."
  }
}

variable "log_delete_after_days" {
  type        = number
  default     = 365
  description = "Days until S3 deletes a run log."

  validation {
    condition     = var.log_delete_after_days > var.log_cool_after_days
    error_message = "log_delete_after_days must be more than log_cool_after_days."
  }
}
