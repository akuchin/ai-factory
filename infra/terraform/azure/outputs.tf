locals {
  public_ips = { for k, m in module.runner : k => m.public_ips["primary-primary"].ip_address }
  hosts = {
    for k, r in var.runners : k => (
      nonsensitive(var.tailscale_auth_key != null)
      ? "ssh://runner@${k}"
      : "ssh://runner@${local.public_ips[k]}"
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
  value = azurerm_user_assigned_identity.factory.client_id
}

output "AZURE_FEDERATION_ISSUER" {
  value = local.oidc_issuer
}

output "AZURE_FEDERATION_SUBJECT" {
  value = local.oidc_subject
}

output "runners" {
  value = {
    for k, r in var.runners : k => {
      name      = k
      vm        = module.runner[k].name
      public_ip = local.public_ips[k]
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
        vm            = module.runner[k].name
        idleMinutes   = var.idle_minutes
      }
    }
  ])
}

output "factory_storage_yaml" {
  value = var.create_object_store ? yamlencode({
    storage = {
      type = "azure-blob"
      azureBlob = {
        account   = azurerm_storage_account.object_store[0].name
        container = azurerm_storage_container.object_store[0].name
      }
    }
  }) : null
}
