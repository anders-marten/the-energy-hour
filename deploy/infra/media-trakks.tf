# media.trakks.org points at the Bunny pull zone in deploy/bunny
# (output media_pullzone_hostname). Set it empty to remove the record.
variable "trakks_media_cname_target" {
  type        = string
  default     = "trakks-media.b-cdn.net"
  description = "Bunny hostname for media.trakks.org, e.g. trakks-media.b-cdn.net."

  validation {
    condition     = var.trakks_media_cname_target == "" || can(regex("^[a-z0-9-]+\\.b-cdn\\.net$", var.trakks_media_cname_target))
    error_message = "Use the pull zone's b-cdn.net hostname."
  }
}

resource "scaleway_domain_record" "trakks_media" {
  count    = var.trakks_media_cname_target == "" ? 0 : 1
  dns_zone = "trakks.org"
  name     = "media"
  type     = "CNAME"
  data     = "${var.trakks_media_cname_target}."
  ttl      = 300
}

# The base URL admin writes into playlist.json. media-job defaults to the same
# value in code (MEDIA_JOB_PUBLIC_BASE_URL in media-job/src/handler.js).
variable "media_public_base_url" {
  type    = string
  default = "https://media.trakks.org"
}
