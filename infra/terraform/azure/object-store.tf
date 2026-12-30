resource "azurerm_resource_group" "object_store" {
  count    = var.create_object_store ? 1 : 0
  provider = azurerm.object_store
  name     = var.object_store_resource_group_name
  location = var.location
  tags     = var.tags
}

resource "azurerm_storage_account" "object_store" {
  count                           = var.create_object_store ? 1 : 0
  provider                        = azurerm.object_store
  name                            = coalesce(var.storage_account_name, "aifstore${substr(sha1(var.subscription_id), 0, 10)}")
  location                        = azurerm_resource_group.object_store[0].location
  resource_group_name             = azurerm_resource_group.object_store[0].name
  account_tier                    = "Standard"
  account_replication_type        = var.replication_type
  min_tls_version                 = "TLS1_2"
  allow_nested_items_to_be_public = false
  shared_access_key_enabled       = false
  tags                            = var.tags

  lifecycle {
    prevent_destroy = true
  }
}

resource "azurerm_storage_container" "object_store" {
  count                 = var.create_object_store ? 1 : 0
  provider              = azurerm.object_store
  name                  = var.container_name
  storage_account_id    = azurerm_storage_account.object_store[0].id
  container_access_type = "private"

  lifecycle {
    prevent_destroy = true
  }
}

resource "azurerm_role_assignment" "object_store" {
  count                = var.create_object_store ? 1 : 0
  provider             = azurerm.object_store
  scope                = azurerm_storage_container.object_store[0].id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = azurerm_user_assigned_identity.factory.principal_id
  principal_type       = "ServicePrincipal"
}

# The container also has the task branches (branches/) and the screenshots (screenshots/).
# A rule with no prefix, or with the prefix of the container only, deletes the branches of open tasks.
resource "azurerm_storage_management_policy" "object_store" {
  count              = var.create_object_store ? 1 : 0
  provider           = azurerm.object_store
  storage_account_id = azurerm_storage_account.object_store[0].id

  rule {
    name    = "run-logs"
    enabled = true

    filters {
      blob_types   = ["blockBlob"]
      prefix_match = ["${azurerm_storage_container.object_store[0].name}/runs/"]
    }

    actions {
      base_blob {
        tier_to_cool_after_days_since_modification_greater_than = var.log_cool_after_days
        delete_after_days_since_modification_greater_than       = var.log_delete_after_days
      }
    }
  }
}
