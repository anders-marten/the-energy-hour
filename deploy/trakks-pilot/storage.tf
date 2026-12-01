variable "bucket_name" {
  description = "Globally unique name for the pilot's static website bucket."
  type        = string
  default     = "trakks-and134-hjalmar-pilot"
}

resource "scaleway_account_project" "pilot" {
  name        = "trakks-hjalmar-pilot"
  description = "Isolated infrastructure for test.trakks.org."
}

resource "scaleway_object_bucket" "site" {
  name          = var.bucket_name
  project_id    = scaleway_account_project.pilot.id
  region        = "fr-par"
  force_destroy = false
}

resource "scaleway_object_bucket_acl" "site" {
  bucket     = scaleway_object_bucket.site.id
  project_id = scaleway_account_project.pilot.id
  acl        = "public-read"
}

resource "scaleway_object_bucket_website_configuration" "site" {
  bucket     = scaleway_object_bucket.site.id
  project_id = scaleway_account_project.pilot.id
  region     = "fr-par"

  index_document {
    suffix = "index.html"
  }

  error_document {
    key = "404.html"
  }
}
