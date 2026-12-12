# mail.trakks.org as a Transactional Email (TEM) sending domain, so the
# admin's sign-in codes and invitations come from a Trakks address with
# strict DMARC instead of the shared mail.photo.ungap.net.
#
# Off by default: turning it on creates the TEM domain and its DNS records
# in the trakks.org zone and waits for TEM to validate them. Switching the
# sender (admin_tem_from = "noreply@mail.trakks.org") is a separate,
# later change, once the domain is validated; until then mail keeps going
# out from the current address. Once applied, make the flag's default true
# (as with enable_trakks_admin_dns), so a later apply without it does not
# remove the domain.

variable "enable_trakks_mail_domain" {
  description = "Create mail.trakks.org as a TEM sending domain, with SPF, DKIM, MX and DMARC records in the trakks.org zone."
  type        = bool
  default     = false
}

variable "trakks_mail_dmarc_policy" {
  description = "DMARC policy for mail.trakks.org. Only TEM sends from it, so quarantine is safe from the start; reject once it has run cleanly for a while."
  type        = string
  default     = "quarantine"

  validation {
    condition     = contains(["none", "quarantine", "reject"], var.trakks_mail_dmarc_policy)
    error_message = "trakks_mail_dmarc_policy must be none, quarantine or reject."
  }
}

locals {
  trakks_mail_domain = "mail.trakks.org"
  trakks_mail_zone   = "trakks.org"
}

# In the TEM project the admin already sends from (admin_tem_project_id),
# so the existing TEM secret key can send from it with no new secret.
resource "scaleway_tem_domain" "trakks_mail" {
  count      = var.enable_trakks_mail_domain ? 1 : 0
  name       = local.trakks_mail_domain
  accept_tos = true
  project_id = var.admin_tem_project_id != "" ? var.admin_tem_project_id : null
  # The records are managed below, so they are visible in the plan.
  autoconfig = false
}

locals {
  # TEM names its DKIM record relative to the sending domain; the record
  # lives in the trakks.org zone, so it gets the "mail" label added. A name
  # already given as a full name is cut back to the same form first.
  trakks_mail_dkim_name = var.enable_trakks_mail_domain ? "${trimsuffix(trimsuffix(scaleway_tem_domain.trakks_mail[0].dkim_name, "."), ".${local.trakks_mail_domain}")}.mail" : ""
}

resource "scaleway_domain_record" "trakks_mail_spf" {
  count    = var.enable_trakks_mail_domain ? 1 : 0
  dns_zone = local.trakks_mail_zone
  name     = "mail"
  type     = "TXT"
  data     = scaleway_tem_domain.trakks_mail[0].spf_value
  ttl      = 3600
}

resource "scaleway_domain_record" "trakks_mail_dkim" {
  count    = var.enable_trakks_mail_domain ? 1 : 0
  dns_zone = local.trakks_mail_zone
  name     = local.trakks_mail_dkim_name
  type     = "TXT"
  data     = scaleway_tem_domain.trakks_mail[0].dkim_config
  ttl      = 3600
}

# TEM recommends an MX record on the sending domain; it points at
# Scaleway's blackhole, since nothing receives mail at mail.trakks.org.
resource "scaleway_domain_record" "trakks_mail_mx" {
  count    = var.enable_trakks_mail_domain ? 1 : 0
  dns_zone = local.trakks_mail_zone
  name     = "mail"
  type     = "MX"
  data     = "${trimsuffix(scaleway_tem_domain.trakks_mail[0].mx_blackhole, ".")}."
  priority = 10
  ttl      = 3600
}

# Written here rather than taken from TEM's suggested dmarc_config, so
# the policy is ours. No rua: nobody reads aggregate reports yet.
resource "scaleway_domain_record" "trakks_mail_dmarc" {
  count    = var.enable_trakks_mail_domain ? 1 : 0
  dns_zone = local.trakks_mail_zone
  name     = "_dmarc.mail"
  type     = "TXT"
  data     = "v=DMARC1; p=${var.trakks_mail_dmarc_policy}"
  ttl      = 3600
}

resource "scaleway_tem_domain_validation" "trakks_mail" {
  count     = var.enable_trakks_mail_domain ? 1 : 0
  domain_id = scaleway_tem_domain.trakks_mail[0].id
  timeout   = 900

  depends_on = [
    scaleway_domain_record.trakks_mail_spf,
    scaleway_domain_record.trakks_mail_dkim,
    scaleway_domain_record.trakks_mail_mx,
    scaleway_domain_record.trakks_mail_dmarc
  ]
}

output "trakks_mail_domain" {
  description = "mail.trakks.org's TEM status, validation and reputation, once enabled."
  value = var.enable_trakks_mail_domain ? {
    status     = scaleway_tem_domain.trakks_mail[0].status
    validated  = scaleway_tem_domain_validation.trakks_mail[0].validated
    reputation = scaleway_tem_domain.trakks_mail[0].reputation
  } : null
}
