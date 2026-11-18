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
  mock_resource "azurerm_network_security_group" {
    defaults = {
      id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ai-factory-runners/providers/Microsoft.Network/networkSecurityGroups/nsg"
    }
  }
}

mock_provider "azuread" {}

variables {
  subscription_id = "00000000-0000-0000-0000-000000000000"
  ssh_public_key  = "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQDQX1fEYQZX7a1PxRtb3bFp1j8M9CW1J85NBVbbtZ3+gdSyM8CBTS0IcppxRIGICXThvLSEmvPefk1YrfqmctA78oCsrDP+oluRUJf43HWkphdAvbhIi8II3GsrDSa/KsnM4v/k8wzexStZO2+fmCyxYedA4j/xEIUFTSCop2c15tIsxxXQlnDv4A65UC2Z+u/8W3Ij0x2W88f7IbOv2a6QRBEIYKEi2PZcvwKK7JIWpx2ZHMO1EtVQMx9SUlWc9GSIMW5Z3VgYjVWVykYkdZx3kEPidh67KXcriCPW+Wiwa2PW73A35cbC9HfHGeVyJc4YHIrwL5Q9xYw/edZdOOHx"
  runners = {
    spot-1 = { size = "Standard_D4s_v5" }
    full-1 = { size = "Standard_D4s_v5", spot = false }
  }
}

run "vm_priority" {
  command = plan

  assert {
    condition     = length(azurerm_linux_virtual_machine.runner) == 2
    error_message = "Expected two VMs."
  }
  assert {
    condition     = azurerm_linux_virtual_machine.runner["spot-1"].priority == "Spot" && azurerm_linux_virtual_machine.runner["spot-1"].eviction_policy == "Deallocate"
    error_message = "The Spot VM must have Spot priority and Deallocate eviction."
  }
  assert {
    condition     = azurerm_linux_virtual_machine.runner["full-1"].priority == "Regular"
    error_message = "The other VM must be Regular."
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
    condition     = length(azurerm_dev_test_global_vm_shutdown_schedule.runner) == 0
    error_message = "No shutdown schedule expected."
  }
}

run "shutdown_on" {
  command = plan

  variables {
    auto_shutdown_time = "2300"
  }

  assert {
    condition     = length(azurerm_dev_test_global_vm_shutdown_schedule.runner) == 2
    error_message = "One shutdown schedule for each VM expected."
  }
}

run "no_service_principal" {
  command = plan

  variables {
    create_service_principal = false
  }

  assert {
    condition     = length(azuread_application.factory) == 0 && length(azurerm_role_assignment.factory) == 0
    error_message = "No application and no role assignment expected."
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

run "cloud_init" {
  command = plan

  assert {
    condition = (
      strcontains(base64decode(azurerm_linux_virtual_machine.runner["spot-1"].custom_data), "/var/lib/containerd")
      && strcontains(base64decode(azurerm_linux_virtual_machine.runner["spot-1"].custom_data), "MaxSessions")
      && !strcontains(lower(base64decode(azurerm_linux_virtual_machine.runner["spot-1"].custom_data)), "tailscale")
    )
    error_message = "cloud-init must have the containerd mount and MaxSessions, and no Tailscale."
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
