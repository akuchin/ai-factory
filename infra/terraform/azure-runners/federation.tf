# The factory runs outside Azure and cannot get a service principal in a company tenant.
# It logs in as this managed identity: it signs a JWT with its own key, and Entra ID trusts
# the issuer of that JWT through the federated credential. The issuer is a static website.
locals {
  oidc_issuer  = trimsuffix(azurerm_storage_account.oidc.primary_web_endpoint, "/")
  oidc_subject = "ai-factory"
  # Azure makes the container $web when it turns on the static website. Terraform does not manage it.
  oidc_container_id = "${azurerm_storage_account.oidc.id}/blobServices/default/containers/$web"
}

resource "azurerm_user_assigned_identity" "factory" {
  name                = "${var.name_prefix}-factory"
  location            = azurerm_resource_group.this.location
  resource_group_name = azurerm_resource_group.this.name
  tags                = var.tags
}

resource "azurerm_role_assignment" "factory" {
  scope              = azurerm_resource_group.this.id
  role_definition_id = azurerm_role_definition.runner_power.role_definition_resource_id
  principal_id       = azurerm_user_assigned_identity.factory.principal_id
  principal_type     = "ServicePrincipal"
}

resource "azurerm_storage_account" "oidc" {
  # Global name: 3 to 24 lower-case letters and digits.
  name                     = "aifoidc${substr(sha1(var.subscription_id), 0, 10)}"
  location                 = azurerm_resource_group.this.location
  resource_group_name      = azurerm_resource_group.this.name
  account_tier             = "Standard"
  account_replication_type = "LRS"
  min_tls_version          = "TLS1_2"
  tags                     = var.tags
}

resource "azurerm_storage_account_static_website" "oidc" {
  storage_account_id = azurerm_storage_account.oidc.id
  # The provider needs one of the two documents. The site has no index page.
  index_document = "index.html"
}

resource "azurerm_storage_blob" "openid_configuration" {
  name                 = ".well-known/openid-configuration"
  storage_container_id = local.oidc_container_id
  type                 = "Block"
  content_type         = "application/json"
  source_content = jsonencode({
    issuer                                = local.oidc_issuer
    jwks_uri                              = "${local.oidc_issuer}/.well-known/jwks.json"
    response_types_supported              = ["id_token"]
    subject_types_supported               = ["public"]
    id_token_signing_alg_values_supported = ["RS256"]
  })
  depends_on = [azurerm_storage_account_static_website.oidc]
}

resource "azurerm_storage_blob" "jwks" {
  name                 = ".well-known/jwks.json"
  storage_container_id = local.oidc_container_id
  type                 = "Block"
  content_type         = "application/json"
  source_content       = file(pathexpand(var.federation_jwks_path))
  depends_on           = [azurerm_storage_account_static_website.oidc]
}

resource "azurerm_federated_identity_credential" "factory" {
  name                      = "${var.name_prefix}-factory"
  user_assigned_identity_id = azurerm_user_assigned_identity.factory.id
  issuer                    = local.oidc_issuer
  subject                   = local.oidc_subject
  audience                  = ["api://AzureADTokenExchange"]
  depends_on                = [azurerm_storage_blob.openid_configuration, azurerm_storage_blob.jwks]
}
