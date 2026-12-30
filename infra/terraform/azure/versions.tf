terraform {
  required_version = ">= 1.10"

  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 4.0"
    }
  }
}

provider "azurerm" {
  features {}
  subscription_id = var.subscription_id

  resource_provider_registrations = "none"
  resource_providers_to_register = [
    "Microsoft.Compute",
    "Microsoft.Network",
    "Microsoft.DevTestLab",
    "Microsoft.ManagedIdentity",
    "Microsoft.Storage",
  ]
}

# The account of the object store has no key login, so Terraform must use only the management API for it.
# The default provider cannot have these settings: it writes the OIDC files with the key of their account.
provider "azurerm" {
  alias               = "object_store"
  subscription_id     = var.subscription_id
  storage_use_azuread = true

  features {
    storage {
      data_plane_available = false
    }
  }

  resource_provider_registrations = "none"
}
