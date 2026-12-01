# Self-hosted media for the site's own player: audio, cover/thumbnail
# images, and the published playlist.json/lyrics the site fetches directly
# from here at runtime (see src/app.js) - CORS is required for that.
# Served from media.the-energy-hour.com through its own Edge Services pipeline.
# Audio/image uploads are manual (scripts/upload-audio.py,
# scripts/upload-images.py); playlist.json and lyrics are published by
# media-job for every track, including the ones imported from
# scripts/legacy-playlist/ (see admin/scripts/import-legacy-tracks.js). The
# GitHub deployer has no access.

variable "media_bucket_name" {
  type    = string
  default = "the-energy-hour-media"
}

variable "media_domain" {
  type    = string
  default = "media.the-energy-hour.com"
}

variable "media_policy_artist_slugs" {
  type        = set(string)
  description = "Enabled Trakks artists. Generate the var-file with node admin/scripts/list-build-targets.js --bucket-policy-vars."
  nullable    = false

  validation {
    condition = alltrue([
      for slug in var.media_policy_artist_slugs :
      slug != "the-energy-hour" && length(slug) <= 63 && can(regex("^[a-z0-9]+(-[a-z0-9]+)*$", slug))
    ])
    error_message = "Use valid Trakks artist slugs. The Energy Hour has separate legacy grants."
  }
}

locals {
  admin_artist_publish_resources = flatten([
    for slug in sort(tolist(var.media_policy_artist_slugs)) : [
      "${var.media_bucket_name}/${slug}/playlist.json",
      "${var.media_bucket_name}/${slug}/lyrics/*",
    ]
  ])
}

resource "scaleway_object_bucket" "media" {
  name          = var.media_bucket_name
  project_id    = scaleway_account_project.site.id
  region        = var.region
  force_destroy = false

  versioning {
    enabled = false
  }

  # Every object here is public read-only data (audio, images, playlist.json,
  # lyrics), so a single wildcard origin keeps this simple and matches the
  # bucket policy's unauthenticated AllowPublicObjectRead below.
  cors_rule {
    allowed_methods = ["GET", "HEAD"]
    allowed_origins = ["*"]
    max_age_seconds = 3600
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "scaleway_object_bucket_acl" "media" {
  bucket     = scaleway_object_bucket.media.id
  project_id = scaleway_account_project.site.id
  acl        = "private"
}

resource "scaleway_object_bucket_policy" "media" {
  bucket     = scaleway_object_bucket.media.id
  project_id = scaleway_account_project.site.id

  policy = jsonencode({
    Id      = "the-energy-hour-media-public-objects"
    Version = "2023-04-17"
    Statement = [
      {
        Sid = "AllowExistingOwner"
        Principal = {
          SCW = "user_id:81771095-0368-4a5f-9482-8e446e12fcb7"
        }
        Action   = ["s3:*"]
        Effect   = "Allow"
        Resource = [var.media_bucket_name, "${var.media_bucket_name}/*"]
      },
      {
        Sid = "AllowExistingCliApplication"
        Principal = {
          SCW = "application_id:d3ac0ade-b166-4bda-a00e-e30872c98635"
        }
        Action   = ["s3:*"]
        Effect   = "Allow"
        Resource = [var.media_bucket_name, "${var.media_bucket_name}/*"]
      },
      {
        Sid       = "AllowPublicObjectRead"
        Principal = "*"
        Action    = ["s3:GetObject"]
        Effect    = "Allow"
        Resource  = ["${var.media_bucket_name}/*"]
      },
      {
        # Least-privilege: the media job only writes new, content-hashed
        # objects, per "Hemligheter som miljövariabler" / separate-identity
        # principle in docs/TRACK_UPLOAD_PLAN.md (see deploy/infra/media-job.tf).
        Sid = "MediaJobPublish"
        Principal = {
          SCW = "application_id:${scaleway_iam_application.media_job.id}"
        }
        Action   = ["s3:PutObject", "s3:GetObject"]
        Effect   = "Allow"
        Resource = ["${var.media_bucket_name}/*"]
      },
      {
        # admin writes an initial "bearbetning pågår" stub for playlist.json
        # (and the lyrics file) the instant a track is submitted, before
        # media-job ever processes it - see admin/src/handler.js's
        # publishTrackEntry() and docs/TRACK_UPLOAD_PLAN.md, "Publicering".
        # Scoped to just these write paths, not audio/cover/thumbnail objects.
        Sid = "AdminPublishStub"
        Principal = {
          SCW = "application_id:${scaleway_iam_application.admin.id}"
        }
        Action = ["s3:PutObject", "s3:GetObject"]
        Effect = "Allow"
        Resource = concat([
          "${var.media_bucket_name}/playlist.json",
          "${var.media_bucket_name}/lyrics/*",
          "${var.media_bucket_name}/the-energy-hour/playlist.json",
          "${var.media_bucket_name}/the-energy-hour/lyrics/*",
        ], local.admin_artist_publish_resources)
      },
      {
        Sid = "AdminPublishHjalmarPlaylist"
        Principal = {
          SCW = "application_id:${scaleway_iam_application.admin.id}"
        }
        Action   = ["s3:PutObject"]
        Effect   = "Allow"
        Resource = ["${var.media_bucket_name}/hjalmar/playlist.json"]
      },
      {
        Sid = "AdminPublishFunkmaPlaylist"
        Principal = {
          SCW = "application_id:${scaleway_iam_application.admin.id}"
        }
        Action   = ["s3:PutObject"]
        Effect   = "Allow"
        Resource = ["${var.media_bucket_name}/funkma/playlist.json"]
      },
      {
        # Hard delete: media-job names processed audio/cover/thumbnail objects
        # <track-id>-<8-char-hash>.<ext>. Keep delete separate from write access
        # and outside the separate website bucket.
        Sid = "AdminDeletePublishedMedia"
        Principal = {
          SCW = "application_id:${scaleway_iam_application.admin.id}"
        }
        Action = ["s3:DeleteObject"]
        Effect = "Allow"
        Resource = [
          "${var.media_bucket_name}/*-*.*",
          "${var.media_bucket_name}/lyrics/*",
          "${var.media_bucket_name}/the-energy-hour/lyrics/*",
        ]
      }
    ]
  })

  depends_on = [scaleway_object_bucket_acl.media]
}

resource "scaleway_edge_services_pipeline" "media" {
  name        = "the-energy-hour-media"
  description = "Audio files for the-energy-hour (media subdomain)."
  project_id  = scaleway_account_project.site.id
}

resource "scaleway_edge_services_backend_stage" "media" {
  pipeline_id = scaleway_edge_services_pipeline.media.id
  project_id  = scaleway_account_project.site.id

  s3_backend_config {
    bucket_name   = scaleway_object_bucket.media.name
    bucket_region = var.region
    is_website    = false
  }
}

resource "scaleway_edge_services_route_stage" "media" {
  pipeline_id = scaleway_edge_services_pipeline.media.id
  project_id  = scaleway_account_project.site.id

  rule {
    backend_stage_id = scaleway_edge_services_backend_stage.media.id

    rule_http_match {
      method_filters = ["get", "head"]

      path_filter {
        path_filter_type = "regex"
        value            = ".*"
      }
    }
  }
}

# Object names carry a content hash and are never overwritten, so a long
# fallback TTL is safe. Objects also send Cache-Control: immutable.
resource "scaleway_edge_services_cache_stage" "media" {
  pipeline_id    = scaleway_edge_services_pipeline.media.id
  route_stage_id = scaleway_edge_services_route_stage.media.id
  project_id     = scaleway_account_project.site.id
  refresh_cache  = "initial"
  fallback_ttl   = 86400
}

resource "scaleway_edge_services_tls_stage" "media" {
  pipeline_id         = scaleway_edge_services_pipeline.media.id
  cache_stage_id      = scaleway_edge_services_cache_stage.media.id
  project_id          = scaleway_account_project.site.id
  managed_certificate = true
}

resource "scaleway_edge_services_dns_stage" "media" {
  pipeline_id  = scaleway_edge_services_pipeline.media.id
  tls_stage_id = scaleway_edge_services_tls_stage.media.id
  project_id   = scaleway_account_project.site.id
  fqdns        = [var.media_domain]
}

resource "scaleway_edge_services_head_stage" "media" {
  pipeline_id   = scaleway_edge_services_pipeline.media.id
  head_stage_id = scaleway_edge_services_dns_stage.media.id
}

output "media_bucket_name" {
  value = scaleway_object_bucket.media.name
}

output "media_edge_pipeline_id" {
  value = scaleway_edge_services_pipeline.media.id
}

output "media_edge_default_fqdn" {
  description = "CNAME target for var.media_domain in Route 53."
  value       = scaleway_edge_services_dns_stage.media.default_fqdn
}
