variable "region" {
  type    = string
  default = "fr-par"
}

variable "organization_id" {
  type = string
}

variable "provider_project_id" {
  type        = string
  description = "Existing project used by the provider until the separate project resource is created."
}

variable "bucket_name" {
  type = string
}

variable "admin_hostname" {
  type    = string
  default = "admin.the-energy-hour.com"
}

variable "admin_email" {
  type      = string
  sensitive = true
  default   = ""
}

variable "admin_passphrase" {
  type      = string
  sensitive = true
  default   = ""
}

variable "admin_session_secret" {
  type      = string
  sensitive = true
  default   = ""
}

variable "admin_tem_project_id" {
  type      = string
  sensitive = true
  default   = ""
}

variable "admin_tem_secret_key" {
  type      = string
  sensitive = true
  default   = ""
}

variable "admin_tem_from" {
  type    = string
  default = "noreply@mail.the-energy-hour.com"
}
