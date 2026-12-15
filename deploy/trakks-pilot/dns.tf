# trakks.org and www.trakks.org point at Bunny pull zone 7108041 (deploy/bunny).
# The records for admin, media and mail are in deploy/infra.
locals {
  bunny_hostname = "trakks-hjalmar-pilot.b-cdn.net."
}

# A CNAME is not allowed at the root of a zone, so it is an ALIAS.
resource "scaleway_domain_record" "apex" {
  dns_zone = "trakks.org"
  name     = ""
  type     = "ALIAS"
  data     = local.bunny_hostname
  ttl      = 300
}

# Bunny redirects www to trakks.org. Its certificate needs this record first.
resource "scaleway_domain_record" "www" {
  dns_zone = "trakks.org"
  name     = "www"
  type     = "CNAME"
  data     = local.bunny_hostname
  ttl      = 300
}
