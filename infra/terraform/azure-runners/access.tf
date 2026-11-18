resource "azurerm_role_definition" "runner_power" {
  name        = "${var.name_prefix}-runner-power"
  scope       = azurerm_resource_group.this.id
  description = "Read, start, and stop the runner VMs of AI Factory."

  permissions {
    actions = [
      "Microsoft.Compute/virtualMachines/read",
      "Microsoft.Compute/virtualMachines/instanceView/read",
      "Microsoft.Compute/virtualMachines/start/action",
      "Microsoft.Compute/virtualMachines/deallocate/action",
    ]
  }

  assignable_scopes = [azurerm_resource_group.this.id]
}

resource "azuread_application" "factory" {
  count        = var.create_service_principal ? 1 : 0
  display_name = "${var.name_prefix}-factory"
}

resource "azuread_service_principal" "factory" {
  count     = var.create_service_principal ? 1 : 0
  client_id = azuread_application.factory[0].client_id
}

resource "azuread_application_password" "factory" {
  count          = var.create_service_principal ? 1 : 0
  application_id = azuread_application.factory[0].id
}

resource "azurerm_role_assignment" "factory" {
  count              = var.create_service_principal ? 1 : 0
  scope              = azurerm_resource_group.this.id
  role_definition_id = azurerm_role_definition.runner_power.role_definition_resource_id
  principal_id       = azuread_service_principal.factory[0].object_id
}
