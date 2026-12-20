# Serverless Job that encodes/remuxes uploaded audio and normalizes cover and
# thumbnail images, then publishes them to the public media bucket. Runs on a
# schedule rather than being triggered per-upload: see "Automatisk
# återhämtning" in docs/TRACK_UPLOAD_PLAN.md and media-job/src/handler.js.
#
# The container image is built and pushed manually with
# media-job/scripts/build-and-push.sh (this project has no CI step that runs
# `tofu apply` or builds containers - see admin/scripts/package.sh for the
# equivalent, CI-driven precedent for the zip-based admin function).

variable "media_job_schedule" {
  type = string
  # Was every 10 minutes; a submitted track is already visible in its
  # "bearbetning pågår" state the instant it's published (see
  # admin/src/handler.js's publishTrackEntry), so this only controls how
  # long it takes to actually become playable - 2 minutes is a reasonable
  # balance against not running the container needlessly often.
  default = "*/2 * * * *"
}

resource "scaleway_registry_namespace" "media_job" {
  name       = "the-energy-hour-media-job"
  project_id = scaleway_account_project.site.id
  region     = var.region
  is_public  = false
}

resource "random_password" "media_job_app" {
  length           = 40
  special          = true
  override_special = "!"
  min_special      = 1
  min_numeric      = 1
  min_upper        = 1
  min_lower        = 1
}

# Name must match the GRANTs in admin/migrations/003_track_processing.sql.
resource "scaleway_rdb_user" "media_job_app" {
  instance_id = data.scaleway_rdb_instance.live.id
  name        = "energy_hour_media_job_app"
  password    = random_password.media_job_app.result
  is_admin    = false
}

resource "scaleway_rdb_privilege" "media_job_app" {
  instance_id   = data.scaleway_rdb_instance.live.id
  user_name     = scaleway_rdb_user.media_job_app.name
  database_name = scaleway_rdb_database.stats.name
  permission    = "readonly"

  lifecycle { ignore_changes = [permission] }
}

resource "scaleway_iam_application" "media_job" {
  name        = "the-energy-hour-media-job"
  description = "Encodes uploaded tracks and publishes them to the media bucket."
}

resource "scaleway_iam_policy" "media_job" {
  name           = "the-energy-hour-media-job"
  application_id = scaleway_iam_application.media_job.id

  rule {
    project_ids = [scaleway_account_project.site.id]
    permission_set_names = [
      "ObjectStorageObjectsRead",
      "ObjectStorageObjectsWrite",
      "ObjectStorageBucketsRead"
    ]
  }
}

resource "scaleway_iam_api_key" "media_job" {
  application_id     = scaleway_iam_application.media_job.id
  default_project_id = scaleway_account_project.site.id
  description        = "The Energy Hour media-job S3 key."

  lifecycle {
    ignore_changes = [expires_at]
  }
}

resource "scaleway_secret" "media_job_database_url" {
  name       = "the-energy-hour-media-job-database-url"
  project_id = scaleway_account_project.site.id
}

resource "scaleway_secret_version" "media_job_database_url" {
  secret_id = scaleway_secret.media_job_database_url.id
  data      = "postgresql://${scaleway_rdb_user.media_job_app.name}:${urlencode(random_password.media_job_app.result)}@${data.scaleway_rdb_instance.live.endpoint_ip}:${data.scaleway_rdb_instance.live.endpoint_port}/${scaleway_rdb_database.stats.name}"
}

resource "scaleway_secret" "media_job_database_ca" {
  name       = "the-energy-hour-media-job-database-ca"
  project_id = scaleway_account_project.site.id
}

resource "scaleway_secret_version" "media_job_database_ca" {
  secret_id = scaleway_secret.media_job_database_ca.id
  data      = data.scaleway_rdb_instance.live.certificate
}

resource "scaleway_secret" "media_job_s3_access_key" {
  name       = "the-energy-hour-media-job-s3-access-key"
  project_id = scaleway_account_project.site.id
}

resource "scaleway_secret_version" "media_job_s3_access_key" {
  secret_id = scaleway_secret.media_job_s3_access_key.id
  data      = scaleway_iam_api_key.media_job.access_key
}

resource "scaleway_secret" "media_job_s3_secret_key" {
  name       = "the-energy-hour-media-job-s3-secret-key"
  project_id = scaleway_account_project.site.id
}

resource "scaleway_secret_version" "media_job_s3_secret_key" {
  secret_id = scaleway_secret.media_job_s3_secret_key.id
  data      = scaleway_iam_api_key.media_job.secret_key
}

# Reuses the same Scaleway TEM project/key as admin (var.admin_tem_*), just
# as its own secret so media-job's Job definition can reference it
# independently of admin's Function - see sendFailureEmail() in
# media-job/src/handler.js. Notifies the single owner (var.admin_email)
# when a track fails processing after it is already publicly visible in
# its "bearbetning pågår" state.
resource "scaleway_secret" "media_job_tem_secret_key" {
  name       = "the-energy-hour-media-job-tem-secret-key"
  project_id = scaleway_account_project.site.id
}

resource "scaleway_secret_version" "media_job_tem_secret_key" {
  secret_id = scaleway_secret.media_job_tem_secret_key.id
  data      = var.admin_tem_secret_key
}

resource "scaleway_secret" "media_job_build_signal_token" {
  name       = "the-energy-hour-media-job-build-signal-token"
  project_id = scaleway_account_project.site.id
}

resource "scaleway_secret_version" "media_job_build_signal_token" {
  secret_id = scaleway_secret.media_job_build_signal_token.id
  data      = var.build_signal_token
}

resource "scaleway_job_definition" "media_job" {
  name                   = "the-energy-hour-media-job"
  project_id             = scaleway_account_project.site.id
  region                 = var.region
  image_uri              = "${scaleway_registry_namespace.media_job.endpoint}/the-energy-hour-media-job:latest"
  cpu_limit              = 1000
  memory_limit           = 2048
  local_storage_capacity = 5000
  timeout                = "900s"

  # Scaleway's default, stated explicitly: without it every plan wants to
  # remove the retry_policy block the API returns. A failed run is not retried.
  retry_policy {
    max_retries = 0
  }

  env = {
    TEH_PLAYLIST_MODE        = var.teh_playlist_mode
    MEDIA_JOB_S3_REGION      = var.region
    MEDIA_JOB_S3_ENDPOINT    = "https://s3.${var.region}.scw.cloud"
    MEDIA_JOB_SOURCE_BUCKET  = scaleway_object_bucket.admin_uploads.name
    MEDIA_JOB_TARGET_BUCKET  = scaleway_object_bucket.media.name
    MEDIA_JOB_TEM_PROJECT_ID = var.admin_tem_project_id
    MEDIA_JOB_TEM_FROM       = var.admin_tem_from
    MEDIA_JOB_TEM_REGION     = var.region
    MEDIA_JOB_NOTIFY_EMAIL   = var.admin_email
  }

  secret_reference {
    secret_id   = scaleway_secret.media_job_database_url.id
    environment = "MEDIA_JOB_DATABASE_URL"
  }
  secret_reference {
    secret_id   = scaleway_secret.media_job_database_ca.id
    environment = "MEDIA_JOB_DATABASE_CA"
  }
  secret_reference {
    secret_id   = scaleway_secret.media_job_s3_access_key.id
    environment = "MEDIA_JOB_S3_ACCESS_KEY"
  }
  secret_reference {
    secret_id   = scaleway_secret.media_job_s3_secret_key.id
    environment = "MEDIA_JOB_S3_SECRET_KEY"
  }
  secret_reference {
    secret_id   = scaleway_secret.media_job_tem_secret_key.id
    environment = "MEDIA_JOB_TEM_SECRET_KEY"
  }
  secret_reference {
    secret_id   = scaleway_secret.media_job_build_signal_token.id
    environment = "BUILD_SIGNAL_TOKEN"
  }

  cron {
    schedule = var.media_job_schedule
    timezone = "UTC"
  }

  # Image updates happen by pushing a new :latest digest to the registry
  # (see media-job/scripts/build-and-push.sh); Jobs pull it on every run, so
  # Terraform does not need to manage the digest.
  lifecycle { ignore_changes = [image_uri] }
}

output "media_job_registry_endpoint" {
  value = scaleway_registry_namespace.media_job.endpoint
}

output "media_job_definition_id" {
  value = scaleway_job_definition.media_job.id
}
