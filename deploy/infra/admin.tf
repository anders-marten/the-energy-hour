# Private upload area and serverless admin API for track metadata and uploads.

variable "admin_upload_bucket_name" {
  type    = string
  default = "the-energy-hour-admin-uploads"
}

variable "bind_admin_domain" {
  type    = bool
  default = true
}

variable "enable_trakks_admin_dns" {
  description = "Add admin.trakks.org DNS and allow it to upload directly to Object Storage."
  type        = bool
  default     = true
}

variable "bind_trakks_admin_domain" {
  description = "Bind admin.trakks.org after its DNS record has propagated."
  type        = bool
  default     = true
}

resource "random_password" "admin_app" {
  length           = 40
  special          = true
  override_special = "!"
  min_special      = 1
  min_numeric      = 1
  min_upper        = 1
  min_lower        = 1
}

resource "scaleway_rdb_user" "admin_app" {
  instance_id = data.scaleway_rdb_instance.live.id
  name        = "energy_hour_admin_app"
  password    = random_password.admin_app.result
  is_admin    = false
}

resource "scaleway_rdb_privilege" "admin_app" {
  instance_id   = data.scaleway_rdb_instance.live.id
  user_name     = scaleway_rdb_user.admin_app.name
  database_name = scaleway_rdb_database.stats.name
  permission    = "readonly"

  lifecycle { ignore_changes = [permission] }
}

resource "scaleway_object_bucket" "admin_uploads" {
  name          = var.admin_upload_bucket_name
  project_id    = scaleway_account_project.site.id
  region        = var.region
  force_destroy = false

  lifecycle_rule {
    id                                     = "incomplete-admin-uploads"
    prefix                                 = "uploads/"
    enabled                                = true
    abort_incomplete_multipart_upload_days = 1
  }

  # The admin UI's browser puts the file directly to this bucket's presigned
  # URL, which is cross-origin from the admin UI itself (served from
  # admin_hostname, not this bucket's endpoint). Without this, the PUT fails
  # the preflight with "Failed to fetch" before it ever reaches the bucket -
  # the bucket stays private either way, since the presigned signature (not
  # CORS) is what authorizes the request, so scoping to admin_hostname here
  # is just precision, not the security boundary.
  cors_rule {
    allowed_methods = ["PUT"]
    allowed_origins = distinct(concat(
      ["https://${var.admin_hostname}"],
      var.enable_trakks_admin_dns ? ["https://admin.trakks.org"] : []
    ))
    allowed_headers = ["*"]
    max_age_seconds = 3600
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "scaleway_object_bucket_acl" "admin_uploads" {
  bucket     = scaleway_object_bucket.admin_uploads.id
  project_id = scaleway_account_project.site.id
  acl        = "private"
}

resource "scaleway_iam_application" "admin" {
  name        = "the-energy-hour-admin"
  description = "Presigned uploads and metadata admin for The Energy Hour."
}

resource "scaleway_iam_policy" "admin" {
  name           = "the-energy-hour-admin"
  application_id = scaleway_iam_application.admin.id

  rule {
    project_ids = [scaleway_account_project.site.id]
    permission_set_names = [
      "ObjectStorageObjectsRead",
      "ObjectStorageObjectsWrite",
      "ObjectStorageObjectsDelete",
      "ObjectStorageBucketsRead"
    ]
  }
}

resource "scaleway_iam_api_key" "admin" {
  application_id     = scaleway_iam_application.admin.id
  default_project_id = scaleway_account_project.site.id
  description        = "The Energy Hour admin upload key."

  lifecycle {
    ignore_changes = [expires_at]
  }
}

resource "scaleway_object_bucket_policy" "admin_uploads" {
  bucket     = scaleway_object_bucket.admin_uploads.id
  project_id = scaleway_account_project.site.id
  policy = jsonencode({
    Id      = "the-energy-hour-admin-upload-objects"
    Version = "2023-04-17"
    Statement = [
      # A bucket policy shuts out every principal it does not name, the
      # Organization owner included. Without these two, OpenTofu itself can no
      # longer read or manage the bucket (same pattern as media.tf and storage.tf).
      {
        Sid       = "AllowExistingOwner"
        Effect    = "Allow"
        Principal = { SCW = "user_id:81771095-0368-4a5f-9482-8e446e12fcb7" }
        Action    = ["s3:*"]
        Resource  = [var.admin_upload_bucket_name, "${var.admin_upload_bucket_name}/*"]
      },
      {
        Sid       = "AllowExistingCliApplication"
        Effect    = "Allow"
        Principal = { SCW = "application_id:d3ac0ade-b166-4bda-a00e-e30872c98635" }
        Action    = ["s3:*"]
        Resource  = [var.admin_upload_bucket_name, "${var.admin_upload_bucket_name}/*"]
      },
      {
        Sid       = "AdminUploadObjects"
        Effect    = "Allow"
        Principal = { SCW = "application_id:${scaleway_iam_application.admin.id}" }
        Action    = ["s3:*"]
        Resource  = [var.admin_upload_bucket_name, "${var.admin_upload_bucket_name}/uploads/*"]
      },
      {
        # Read-only: the media job only downloads already-validated uploads,
        # it never writes to this bucket (see deploy/infra/media-job.tf).
        Sid       = "MediaJobReadUploads"
        Effect    = "Allow"
        Principal = { SCW = "application_id:${scaleway_iam_application.media_job.id}" }
        Action    = ["s3:GetObject"]
        Resource  = ["${var.admin_upload_bucket_name}/uploads/*"]
      }
    ]
  })
  depends_on = [scaleway_object_bucket_acl.admin_uploads]
}


resource "scaleway_function_namespace" "admin" {
  name        = "the-energy-hour-admin"
  description = "Authenticated track metadata and media upload admin."
  project_id  = scaleway_account_project.site.id
  region      = var.region
}

resource "scaleway_function" "admin" {
  name         = "admin"
  namespace_id = scaleway_function_namespace.admin.id
  runtime      = "node24"
  handler      = "src/handler.handle"
  privacy      = "public"
  http_option  = "redirected"
  min_scale    = 0
  max_scale    = 2
  # Raised from 256/10 so /validate can download and parse a full audio or
  # image upload (sha256 + duration/dimension probing) within one invocation.
  memory_limit = 512
  timeout      = 30

  environment_variables = {
    TEH_PLAYLIST_MODE   = var.teh_playlist_mode
    ADMIN_S3_REGION     = var.region
    ADMIN_S3_ENDPOINT   = "https://s3.${var.region}.scw.cloud"
    ADMIN_UPLOAD_BUCKET = scaleway_object_bucket.admin_uploads.name
    # Same credentials as ADMIN_S3_*, just a different bucket - see
    # "AdminPublishStub" in deploy/infra/media.tf for the write grant.
    ADMIN_MEDIA_BUCKET          = scaleway_object_bucket.media.name
    ADMIN_MEDIA_PUBLIC_BASE_URL = var.media_public_base_url
    ADMIN_SITE_BUCKET           = scaleway_object_bucket.site.name
    # Hardcoded to match the existing precedent in stats.tf's
    # STATS_ALLOWED_ORIGINS - there is no separate site-domain variable.
    ADMIN_SITE_BASE_URL = "https://the-energy-hour.com"
    ADMIN_TEM_REGION    = var.region
  }

  secret_environment_variables = {
    ADMIN_DATABASE_URL   = "postgresql://${scaleway_rdb_user.admin_app.name}:${urlencode(random_password.admin_app.result)}@${data.scaleway_rdb_instance.live.endpoint_ip}:${data.scaleway_rdb_instance.live.endpoint_port}/${scaleway_rdb_database.stats.name}"
    ADMIN_DATABASE_CA    = data.scaleway_rdb_instance.live.certificate
    ADMIN_S3_ACCESS_KEY  = scaleway_iam_api_key.admin.access_key
    ADMIN_S3_SECRET_KEY  = scaleway_iam_api_key.admin.secret_key
    ADMIN_EMAIL          = var.admin_email
    ADMIN_PASSPHRASE     = var.admin_passphrase
    ADMIN_SESSION_SECRET = var.admin_session_secret
    ADMIN_TEM_PROJECT_ID = var.admin_tem_project_id
    ADMIN_TEM_SECRET_KEY = var.admin_tem_secret_key
    ADMIN_TEM_FROM       = var.admin_tem_from
    BUILD_SIGNAL_TOKEN   = var.build_signal_token
  }

  lifecycle { ignore_changes = [zip_file, zip_hash, deploy] }
}

resource "scaleway_function_domain" "admin" {
  count       = var.bind_admin_domain ? 1 : 0
  function_id = scaleway_function.admin.id
  hostname    = var.admin_hostname
}

resource "scaleway_domain_record" "trakks_admin" {
  count    = var.enable_trakks_admin_dns ? 1 : 0
  dns_zone = "trakks.org"
  name     = "admin"
  type     = "CNAME"
  data     = "${trimsuffix(scaleway_function.admin.domain_name, ".")}."
  ttl      = 300
}

resource "scaleway_function_domain" "trakks_admin" {
  count       = var.bind_trakks_admin_domain ? 1 : 0
  function_id = scaleway_function.admin.id
  hostname    = "admin.trakks.org"

  depends_on = [scaleway_domain_record.trakks_admin]

  lifecycle {
    precondition {
      condition     = var.enable_trakks_admin_dns
      error_message = "Enable the admin alias DNS and verify propagation before binding the domain."
    }
  }
}

output "admin_function_id" {
  value = scaleway_function.admin.id
}

