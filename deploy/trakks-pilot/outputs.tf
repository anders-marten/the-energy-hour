output "pilot_url" {
  value = "https://test.trakks.org/hjalmar/"
}

output "project_id" {
  value = scaleway_account_project.pilot.id
}

output "bucket_name" {
  value = scaleway_object_bucket.site.name
}

output "pipeline_id" {
  value = scaleway_edge_services_pipeline.site.id
}

output "edge_endpoint" {
  value = scaleway_edge_services_dns_stage.site.default_fqdn
}
