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
