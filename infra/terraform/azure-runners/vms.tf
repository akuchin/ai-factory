resource "azurerm_public_ip" "runner" {
  for_each            = var.runners
  name                = "${var.name_prefix}-${each.key}-ip"
  location            = azurerm_resource_group.this.location
  resource_group_name = azurerm_resource_group.this.name
  allocation_method   = "Static"
  sku                 = "Standard"
  tags                = var.tags
}

resource "azurerm_network_interface" "runner" {
  for_each            = var.runners
  name                = "${var.name_prefix}-${each.key}-nic"
  location            = azurerm_resource_group.this.location
  resource_group_name = azurerm_resource_group.this.name
  tags                = var.tags

  ip_configuration {
    name                          = "primary"
    subnet_id                     = azurerm_subnet.this.id
    private_ip_address_allocation = "Dynamic"
    public_ip_address_id          = azurerm_public_ip.runner[each.key].id
  }
}

resource "azurerm_linux_virtual_machine" "runner" {
  for_each              = var.runners
  name                  = "${var.name_prefix}-${each.key}"
  location              = azurerm_resource_group.this.location
  resource_group_name   = azurerm_resource_group.this.name
  size                  = each.value.size
  admin_username        = "runner"
  network_interface_ids = [azurerm_network_interface.runner[each.key].id]
  tags                  = var.tags

  priority        = each.value.spot ? "Spot" : "Regular"
  eviction_policy = each.value.spot ? "Deallocate" : null
  max_bid_price   = each.value.spot ? -1 : null

  disable_password_authentication = true

  admin_ssh_key {
    username   = "runner"
    public_key = var.ssh_public_key
  }

  # Not ephemeral: an ephemeral OS disk is lost when Azure deallocates the VM.
  os_disk {
    caching              = "ReadWrite"
    storage_account_type = "StandardSSD_LRS"
  }

  source_image_reference {
    publisher = "Canonical"
    offer     = "ubuntu-24_04-lts"
    sku       = "server"
    version   = "latest"
  }

  custom_data = base64encode(templatefile("${path.module}/cloud-init.yaml.tftpl", {
    runner_name        = each.key
    tailscale_auth_key = var.tailscale_auth_key
  }))

  # A change of custom_data makes Azure replace the VM. Use "terraform apply -replace" to force it.
  lifecycle {
    ignore_changes = [custom_data]
  }
}

resource "azurerm_managed_disk" "data" {
  for_each             = var.runners
  name                 = "${var.name_prefix}-${each.key}-data"
  location             = azurerm_resource_group.this.location
  resource_group_name  = azurerm_resource_group.this.name
  storage_account_type = "StandardSSD_LRS"
  create_option        = "Empty"
  disk_size_gb         = each.value.data_disk_gb
  tags                 = var.tags
}

resource "azurerm_virtual_machine_data_disk_attachment" "data" {
  for_each           = var.runners
  managed_disk_id    = azurerm_managed_disk.data[each.key].id
  virtual_machine_id = azurerm_linux_virtual_machine.runner[each.key].id
  lun                = 0
  caching            = "ReadOnly"
}

resource "azurerm_dev_test_global_vm_shutdown_schedule" "runner" {
  for_each              = var.auto_shutdown_time == null ? {} : var.runners
  virtual_machine_id    = azurerm_linux_virtual_machine.runner[each.key].id
  location              = azurerm_resource_group.this.location
  enabled               = true
  daily_recurrence_time = var.auto_shutdown_time
  timezone              = var.auto_shutdown_timezone
  tags                  = var.tags

  notification_settings {
    enabled = false
  }
}
