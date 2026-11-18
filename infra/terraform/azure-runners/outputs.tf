locals {
  hosts = {
    for k, r in var.runners : k => (
      nonsensitive(var.tailscale_auth_key != null)
      ? "ssh://runner@${k}"
      : "ssh://runner@${azurerm_public_ip.runner[k].ip_address}"
    )
  }
}

output "AZURE_TENANT_ID" {
  value = data.azurerm_client_config.current.tenant_id
}

output "AZURE_SUBSCRIPTION_ID" {
  value = var.subscription_id
}

output "AZURE_CLIENT_ID" {
  value = var.create_service_principal ? azuread_application.factory[0].client_id : null
}

output "AZURE_CLIENT_SECRET" {
  value     = var.create_service_principal ? azuread_application_password.factory[0].value : null
  sensitive = true
}

output "runners" {
  value = {
    for k, r in var.runners : k => {
      name      = k
      vm        = azurerm_linux_virtual_machine.runner[k].name
      public_ip = azurerm_public_ip.runner[k].ip_address
      host      = local.hosts[k]
    }
  }
}

output "factory_runners_yaml" {
  value = yamlencode([
    for k, r in var.runners : {
      name  = k
      type  = "docker"
      host  = local.hosts[k]
      slots = r.slots
      pull  = "always"
      power = {
        provider      = "azure-vm"
        resourceGroup = azurerm_resource_group.this.name
        vm            = azurerm_linux_virtual_machine.runner[k].name
        idleMinutes   = var.idle_minutes
      }
    }
  ])
}
