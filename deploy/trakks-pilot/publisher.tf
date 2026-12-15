# The identity GitHub Actions publishes Trakks with (publish-artist.sh and the
# homepage job). Its API key was made by hand and is only in the GitHub
# environment trakks-pilot, so the secret is never in the state.
resource "scaleway_iam_application" "publisher" {
  name        = "trakks-hjalmar-pilot-ci"
  description = "GitHub workflow identity for pilot object storage"
}

# Delete is needed to remove the pages of deleted tracks.
resource "scaleway_iam_policy" "publisher" {
  name           = "trakks-hjalmar-pilot-ci"
  application_id = scaleway_iam_application.publisher.id

  rule {
    project_ids = [scaleway_account_project.pilot.id]
    permission_set_names = [
      "ObjectStorageObjectsDelete",
      "ObjectStorageObjectsRead",
      "ObjectStorageObjectsWrite",
    ]
  }
}
