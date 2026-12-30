mock_provider "azurerm" {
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

mock_provider "azurerm" {
  alias = "object_store"
}

mock_provider "azapi" {}
mock_provider "modtm" {}
mock_provider "random" {}
mock_provider "tls" {}

# terraform test also reads terraform.tfvars. These values make the tests independent of it.
variables {
  create_object_store    = false
  auto_shutdown_time     = "2300"
  auto_shutdown_timezone = "UTC"
  ssh_allowed_cidrs      = []
  tailscale_auth_key     = null
  federation_jwks_path   = "tests/jwks.json"
  subscription_id        = "00000000-0000-0000-0000-000000000000"
  ssh_public_key         = "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQDQX1fEYQZX7a1PxRtb3bFp1j8M9CW1J85NBVbbtZ3+gdSyM8CBTS0IcppxRIGICXThvLSEmvPefk1YrfqmctA78oCsrDP+oluRUJf43HWkphdAvbhIi8II3GsrDSa/KsnM4v/k8wzexStZO2+fmCyxYedA4j/xEIUFTSCop2c15tIsxxXQlnDv4A65UC2Z+u/8W3Ij0x2W88f7IbOv2a6QRBEIYKEi2PZcvwKK7JIWpx2ZHMO1EtVQMx9SUlWc9GSIMW5Z3VgYjVWVykYkdZx3kEPidh67KXcriCPW+Wiwa2PW73A35cbC9HfHGeVyJc4YHIrwL5Q9xYw/edZdOOHx"
  runners = {
    build-1 = { size = "Standard_D4s_v5" }
    build-2 = { size = "Standard_D4s_v5", data_disk_gb = 64 }
  }
}

run "vms" {
  command = plan

  assert {
    condition     = length(module.runner) == 2
    error_message = "Expected two VMs."
  }
  assert {
    condition     = module.runner["build-1"].virtual_machine.priority == "Regular"
    error_message = "The VM must be Regular."
  }
  assert {
    condition     = module.runner["build-1"].virtual_machine.admin_username == "runner" && module.runner["build-1"].virtual_machine.disable_password_authentication
    error_message = "The admin must be runner with no password login."
  }
  assert {
    condition     = length(module.runner["build-1"].virtual_machine.os_disk[0].diff_disk_settings) == 0
    error_message = "The OS disk must not be ephemeral."
  }
  assert {
    condition     = local.shutdown_schedules["daily"].daily_recurrence_time == "2300"
    error_message = "The daily shutdown must be at 2300."
  }
}

run "no_ssh_rule" {
  command = plan

  assert {
    condition     = length([for r in azurerm_network_security_group.this.security_rule : r if r.name == "allow-ssh"]) == 0
    error_message = "allow-ssh must not exist."
  }
  assert {
    condition     = length([for r in azurerm_network_security_group.this.security_rule : r if r.name == "deny-all-inbound"]) == 1
    error_message = "deny-all-inbound must exist."
  }
}

run "ssh_rule" {
  command = plan

  variables {
    ssh_allowed_cidrs = ["203.0.113.10/32"]
  }

  assert {
    condition     = length([for r in azurerm_network_security_group.this.security_rule : r if r.name == "allow-ssh" && contains(r.source_address_prefixes, "203.0.113.10/32")]) == 1
    error_message = "allow-ssh must have the CIDR as source."
  }
}

run "shutdown_off" {
  command = plan

  variables {
    auto_shutdown_time = null
  }

  assert {
    condition     = length(local.shutdown_schedules) == 0
    error_message = "No shutdown schedule expected."
  }
}

run "role_actions" {
  command = plan

  assert {
    condition = toset(one(azurerm_role_definition.runner_power.permissions).actions) == toset([
      "Microsoft.Compute/virtualMachines/read",
      "Microsoft.Compute/virtualMachines/instanceView/read",
      "Microsoft.Compute/virtualMachines/start/action",
      "Microsoft.Compute/virtualMachines/deallocate/action",
    ])
    error_message = "The role must have exactly the four actions."
  }
}

run "federation" {
  command = apply

  assert {
    condition     = azurerm_federated_identity_credential.factory.issuer == "https://aifoidc.z6.web.core.windows.net"
    error_message = "The issuer must be the web endpoint with no trailing slash, as in the JWT."
  }
  assert {
    condition     = jsondecode(azurerm_storage_blob.openid_configuration.source_content).issuer == azurerm_federated_identity_credential.factory.issuer
    error_message = "The discovery document and the federated credential must have the same issuer."
  }
  assert {
    condition     = azurerm_federated_identity_credential.factory.audience == tolist(["api://AzureADTokenExchange"]) && azurerm_federated_identity_credential.factory.subject == "ai-factory"
    error_message = "Wrong audience or subject."
  }
  assert {
    condition     = azurerm_role_assignment.factory.principal_id == azurerm_user_assigned_identity.factory.principal_id
    error_message = "The role must go to the managed identity."
  }
}

run "cloud_init" {
  command = plan

  assert {
    condition = (
      strcontains(base64decode(module.runner["build-1"].virtual_machine.custom_data), "/var/lib/containerd")
      && strcontains(base64decode(module.runner["build-1"].virtual_machine.custom_data), "MaxSessions")
      && strcontains(base64decode(module.runner["build-1"].virtual_machine.custom_data), "PasswordAuthentication no")
      && strcontains(base64decode(module.runner["build-1"].virtual_machine.custom_data), "fail2ban")
      && !strcontains(lower(base64decode(module.runner["build-1"].virtual_machine.custom_data)), "tailscale")
    )
    error_message = "cloud-init must have the containerd mount, MaxSessions, no password login, fail2ban, and no Tailscale."
  }
}

run "invalid_runner_key" {
  command = plan

  variables {
    runners = {
      Build_1 = { size = "Standard_D4s_v5" }
    }
  }

  expect_failures = [var.runners]
}

run "invalid_shutdown_time" {
  command = plan

  variables {
    auto_shutdown_time = "2500"
  }

  expect_failures = [var.auto_shutdown_time]
}
