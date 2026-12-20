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

# A fine-grained GitHub token for this repository only, with the single
# permission Actions: read and write. Admin and media-job use it to start a
# rebuild when published data changes (createBuildSignal in
# scripts/artist-media.mjs). Pass it as TF_VAR_build_signal_token or in the
# var-file. Required, so that an apply without it cannot switch the signal off.
variable "build_signal_token" {
  type      = string
  sensitive = true

  validation {
    condition     = length(var.build_signal_token) > 0
    error_message = "Set build_signal_token to the GitHub token that starts the site builds."
  }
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

# The admin's and media-job's sender: mail.trakks.org, a TEM domain
# managed in tem-trakks.tf. Keep it out of the var-file, so production
# cannot drift back to an older sender.
variable "admin_tem_from" {
  type    = string
  default = "noreply@mail.trakks.org"
}

variable "teh_playlist_mode" {
  description = "The Energy Hour playlist authority and mirroring mode for admin and media-job."
  type        = string
  # Production runs prefixed: writers update the-energy-hour/playlist.json and
  # mirror it to the root playlist.json. See MULTI_ARTIST_MEDIA_HANDOVER.md.
  default = "prefixed"

  validation {
    condition     = contains(["root", "mirror", "prefixed"], var.teh_playlist_mode)
    error_message = "teh_playlist_mode must be root, mirror, or prefixed."
  }
}
