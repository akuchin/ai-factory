locals {
  shutdown_schedules = var.auto_shutdown_time == null ? {} : {
    daily = {
      daily_recurrence_time = var.auto_shutdown_time
      timezone              = var.auto_shutdown_timezone
    }
  }
}

module "runner" {
  source   = "Azure/avm-res-compute-virtualmachine/azurerm"
  version  = "0.21.0"
  for_each = var.runners

  name                = "${var.name_prefix}-${each.key}"
  location            = azurerm_resource_group.this.location
  resource_group_name = azurerm_resource_group.this.name
  zone                = null
  os_type             = "Linux"
  sku_size            = each.value.size
  tags                = var.tags

  enable_telemetry = false
  # The module default is true. It needs the EncryptionAtHost feature on the subscription.
  encryption_at_host_enabled = false

  account_credentials = {
    admin_credentials = {
      username                           = "runner"
      ssh_keys                           = [var.ssh_public_key]
      generate_admin_password_or_ssh_key = false
    }
    password_authentication_disabled = true
  }

  # Not ephemeral: an ephemeral OS disk is lost when Azure deallocates the VM.
  os_disk = {
    caching              = "ReadWrite"
    storage_account_type = "StandardSSD_LRS"
  }

  source_image_reference = {
    publisher = "Canonical"
    offer     = "ubuntu-24_04-lts"
    sku       = "server"
    version   = "latest"
  }

  # The module has no ignore_changes: a change of the template replaces the VM. The data disk stays.
  custom_data = base64encode(templatefile("${path.module}/cloud-init.yaml.tftpl", {
    runner_name        = each.key
    tailscale_auth_key = var.tailscale_auth_key
  }))

  network_interfaces = {
    primary = {
      name = "${var.name_prefix}-${each.key}-nic"
      ip_configurations = {
        primary = {
          name                          = "primary"
          private_ip_subnet_resource_id = azurerm_subnet.this.id
          create_public_ip_address      = true
          public_ip_address_name        = "${var.name_prefix}-${each.key}-ip"
        }
      }
    }
  }

  public_ip_configuration_details = {
    allocation_method = "Static"
    sku               = "Standard"
    zones             = []
  }

  data_disk_managed_disks = {
    data = {
      name                 = "${var.name_prefix}-${each.key}-data"
      lun                  = 0
      caching              = "ReadOnly"
      storage_account_type = "StandardSSD_LRS"
      disk_size_gb         = each.value.data_disk_gb
    }
  }

  shutdown_schedules = local.shutdown_schedules
}
