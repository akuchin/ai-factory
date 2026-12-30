mock_provider "azurerm" {
  override_during = plan

  mock_resource "azurerm_resource_group" {
    defaults = {
      id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ai-factory-runners"
    }
  }
  mock_resource "azurerm_subnet" {
    defaults = {
      id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ai-factory-runners/providers/Microsoft.Network/virtualNetworks/v/subnets/s"
    }
  }
  mock_resource "azurerm_network_interface" {
    defaults = {
      id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ai-factory-runners/providers/Microsoft.Network/networkInterfaces/n"
    }
  }
  mock_resource "azurerm_managed_disk" {
    defaults = {
      id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ai-factory-runners/providers/Microsoft.Compute/disks/d"
    }
  }
  mock_resource "azurerm_linux_virtual_machine" {
    defaults = {
      id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ai-factory-runners/providers/Microsoft.Compute/virtualMachines/vm"
    }
  }
  mock_resource "azurerm_public_ip" {
    defaults = {
      id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ai-factory-runners/providers/Microsoft.Network/publicIPAddresses/ip"
    }
  }
  mock_resource "azurerm_storage_account" {
    defaults = {
      id                   = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ai-factory-runners/providers/Microsoft.Storage/storageAccounts/aifoidc"
      primary_web_endpoint = "https://aifoidc.z6.web.core.windows.net/"
    }
  }
  mock_resource "azurerm_user_assigned_identity" {
    defaults = {
      id           = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ai-factory-runners/providers/Microsoft.ManagedIdentity/userAssignedIdentities/f"
      principal_id = "00000000-0000-0000-0000-000000000002"
    }
  }
  mock_resource "azurerm_network_security_group" {
    defaults = {
      id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ai-factory-runners/providers/Microsoft.Network/networkSecurityGroups/nsg"
    }
  }
}

mock_provider "azapi" {}
mock_provider "modtm" {}
mock_provider "random" {}
mock_provider "tls" {}

mock_provider "azurerm" {
  alias           = "object_store"
  override_during = plan

  mock_resource "azurerm_storage_account" {
    defaults = {
      id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ai-factory-storage/providers/Microsoft.Storage/storageAccounts/aifstore"
    }
  }
  mock_resource "azurerm_storage_container" {
    defaults = {
      id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ai-factory-storage/providers/Microsoft.Storage/storageAccounts/aifstore/blobServices/default/containers/logs"
    }
  }
}

# terraform test also reads terraform.tfvars. These values make the tests independent of it.
variables {
  subscription_id       = "00000000-0000-0000-0000-000000000000"
  ssh_public_key        = "ssh-ed25519 AAAATEST factory"
  federation_jwks_path  = "tests/jwks.json"
  create_object_store   = true
  runners               = {}
  storage_account_name  = null
  container_name        = "logs"
  log_cool_after_days   = 30
  log_delete_after_days = 365
}

run "lifecycle_rules_touch_only_the_run_logs" {
  command = plan

  assert {
    condition = alltrue([
      for r in azurerm_storage_management_policy.object_store[0].rule :
      length(r.filters) == 1 && try(length(r.filters[0].prefix_match) > 0, false)
      && try(alltrue([for p in r.filters[0].prefix_match : startswith(p, "logs/runs/")]), false)
    ])
    error_message = "Each rule must have a prefix in runs/: the container also has the task branches."
  }
}

run "factory_has_access_to_the_container_only" {
  command = plan

  assert {
    condition     = azurerm_role_assignment.object_store[0].scope == azurerm_storage_container.object_store[0].id
    error_message = "The role must be on the container, not on the account."
  }
  assert {
    condition     = azurerm_role_assignment.object_store[0].principal_id == azurerm_user_assigned_identity.factory.principal_id
    error_message = "The role must go to the identity of the factory."
  }
}

run "no_public_access_and_no_key_login" {
  command = plan

  assert {
    condition = (
      !azurerm_storage_account.object_store[0].allow_nested_items_to_be_public
      && !azurerm_storage_account.object_store[0].shared_access_key_enabled
      && azurerm_storage_container.object_store[0].container_access_type == "private"
    )
    error_message = "The run logs and the screenshots must stay private."
  }
}

run "delete_before_cool" {
  command = plan

  variables {
    log_delete_after_days = 30
  }

  expect_failures = [var.log_delete_after_days]
}

run "off_by_default" {
  command = plan

  variables {
    create_object_store = null
  }

  assert {
    condition     = length(azurerm_storage_account.object_store) == 0 && length(azurerm_resource_group.object_store) == 0
    error_message = "A runner setup with no object store must stay as it is."
  }
}
