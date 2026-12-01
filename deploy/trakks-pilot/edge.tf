resource "scaleway_edge_services_plan" "pilot" {
  name       = "starter"
  project_id = scaleway_account_project.pilot.id
}

resource "scaleway_edge_services_pipeline" "site" {
  name        = "trakks-hjalmar-pilot"
  description = "Edge Services pipeline for test.trakks.org."
  project_id  = scaleway_account_project.pilot.id

  depends_on = [scaleway_edge_services_plan.pilot]
}

resource "scaleway_edge_services_backend_stage" "site" {
  pipeline_id = scaleway_edge_services_pipeline.site.id
  project_id  = scaleway_account_project.pilot.id

  depends_on = [
    scaleway_object_bucket_acl.site,
    scaleway_object_bucket_website_configuration.site,
  ]

  s3_backend_config {
    bucket_name   = scaleway_object_bucket.site.name
    bucket_region = "fr-par"
    is_website    = true
  }
}

resource "scaleway_edge_services_route_stage" "site" {
  pipeline_id = scaleway_edge_services_pipeline.site.id
  project_id  = scaleway_account_project.pilot.id

  rule {
    backend_stage_id = scaleway_edge_services_backend_stage.site.id

    rule_http_match {
      method_filters = ["get", "head"]

      path_filter {
        path_filter_type = "regex"
        value            = ".*"
      }
    }
  }
}

resource "scaleway_edge_services_cache_stage" "site" {
  pipeline_id    = scaleway_edge_services_pipeline.site.id
  route_stage_id = scaleway_edge_services_route_stage.site.id
  project_id     = scaleway_account_project.pilot.id
  refresh_cache  = "initial"
  fallback_ttl   = 300
}

resource "scaleway_edge_services_tls_stage" "site" {
  pipeline_id         = scaleway_edge_services_pipeline.site.id
  cache_stage_id      = scaleway_edge_services_cache_stage.site.id
  project_id          = scaleway_account_project.pilot.id
  managed_certificate = true
}

resource "scaleway_edge_services_dns_stage" "site" {
  pipeline_id  = scaleway_edge_services_pipeline.site.id
  tls_stage_id = scaleway_edge_services_tls_stage.site.id
  fqdns        = ["test.trakks.org"]
  project_id   = scaleway_account_project.pilot.id
}

resource "scaleway_edge_services_head_stage" "site" {
  pipeline_id   = scaleway_edge_services_pipeline.site.id
  head_stage_id = scaleway_edge_services_dns_stage.site.id
}
