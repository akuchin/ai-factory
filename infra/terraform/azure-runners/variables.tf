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
