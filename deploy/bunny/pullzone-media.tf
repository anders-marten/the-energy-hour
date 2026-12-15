# Pull zone for media.trakks.org: audio, covers, energy curves, lyrics and
# playlist.json from the Scaleway bucket the-energy-hour-media. The bucket is
# public for reads and answers with CORS (*) and Cache-Control on every
# object, so the zone passes both through:
# - media objects carry a content hash and "immutable", so they stay cached;
# - playlist.json and lyrics are "no-cache" and are fetched fresh.
# media.the-energy-hour.com is the old address of the same files. No published
# playlist uses it, but old links should keep working.
resource "bunnynet_pullzone" "media" {
  name = "trakks-media"

  # Respect the origin's Cache-Control (-1) in the CDN and in browsers.
  cache_expiration_time         = -1
  cache_expiration_time_browser = -1
  # The bucket already sends Access-Control-Allow-Origin: *. Bunny's own CORS
  # option would add a second header, which browsers reject.
  cors_enabled = false
  # Players, podcatchers and link previews often send no Referer.
  block_no_referer = false
  # Every URL is unique per file; a query string never changes the object.
  cache_vary       = []
  sort_querystring = true
  strip_cookies    = true

  log_anonymized       = true
  log_anonymized_style = "OneDigit"

  origin {
    type                = "OriginUrl"
    url                 = "https://the-energy-hour-media.s3.fr-par.scw.cloud"
    follow_redirects    = false
    verify_ssl          = true
    forward_host_header = false
  }

  routing {
    tier  = "Standard"
    zones = ["EU"]
  }
}

# The custom hostname needs the CNAME in deploy/infra to resolve first, so
# Bunny can issue its certificate. Set false only to rebuild from scratch.
variable "enable_media_hostname" {
  type    = bool
  default = true
}

resource "bunnynet_pullzone_hostname" "media" {
  count       = var.enable_media_hostname ? 1 : 0
  pullzone    = bunnynet_pullzone.media.id
  name        = "media.trakks.org"
  tls_enabled = true
  force_ssl   = true
}

# The old address. Its CNAME is in Route 53 (the-energy-hour.com) and must
# point at trakks-media.b-cdn.net before Bunny can issue the certificate.
# Set false to apply the other changes before the record has moved.
variable "enable_old_media_hostname" {
  type    = bool
  default = true
}

resource "bunnynet_pullzone_hostname" "old_media" {
  count       = var.enable_old_media_hostname ? 1 : 0
  pullzone    = bunnynet_pullzone.media.id
  name        = "media.the-energy-hour.com"
  tls_enabled = true
  force_ssl   = true
}

output "media_pullzone_id" {
  value = bunnynet_pullzone.media.id
}

output "media_pullzone_hostname" {
  description = "CNAME target for media.trakks.org (deploy/infra var.trakks_media_cname_target)."
  value       = "${bunnynet_pullzone.media.name}.b-cdn.net"
}
