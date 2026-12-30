variable "subscription_id" {
  type        = string
  description = "Azure subscription ID."
}

variable "location" {
  type    = string
  default = "westeurope"
}

variable "resource_group_name" {
  type    = string
  default = "ai-factory-runners"
}

variable "name_prefix" {
  type    = string
  default = "ai-factory"
}

variable "address_space" {
  type    = string
  default = "10.42.0.0/16"
}

variable "subnet_prefix" {
  type    = string
  default = "10.42.1.0/24"
}

variable "ssh_public_key" {
  type        = string
  description = "Public key of the factory. It is the login key of the user runner."
}

variable "federation_jwks_path" {
  type        = string
  default     = "~/.ai-factory/azure/federation-jwks.json"
  description = "Public JWKS from federation-key.sh."
}

variable "ssh_allowed_cidrs" {
  type        = list(string)
  default     = []
  description = "Sources that may open port 22. Empty: no SSH rule (use Tailscale)."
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

variable "object_store_resource_group_name" {
  type        = string
  default     = "ai-factory-storage"
  description = "Resource group of the object store. It is not the group of the VMs: the role runner-power applies to that full group."
}

variable "storage_account_name" {
  type        = string
  default     = null
  description = "Global name of the storage account, or null for a name from the subscription ID."

  validation {
    condition     = var.storage_account_name == null || can(regex("^[a-z0-9]{3,24}$", var.storage_account_name))
    error_message = "storage_account_name must be null or 3 to 24 lower-case letters and digits."
  }
}

variable "container_name" {
  type    = string
  default = "factory"
}

variable "replication_type" {
  type        = string
  default     = "ZRS"
  description = "Replication of the storage account. ZRS keeps the data when one zone is lost."
}

variable "log_cool_after_days" {
  type        = number
  default     = 30
  description = "Days until a run log moves to the cool tier."
}

variable "log_delete_after_days" {
  type        = number
  default     = 365
  description = "Days until Azure deletes a run log."

  validation {
    condition     = var.log_delete_after_days > var.log_cool_after_days
    error_message = "log_delete_after_days must be more than log_cool_after_days."
  }
}
