# The read-only role CI uses to list and build enabled artists
# (GitHub secret ARTIST_PROFILE_DATABASE_URL). It was created outside OpenTofu
# on 2026-11-29 and imported here. Its password exists only in that secret: the
# provider requires a password argument, so a write-only one is given, but
# ignore_changes on its version keeps OpenTofu from ever sending it. To rotate,
# drop the ignore_changes, bump the version, apply, and set the secret anew. Its table grants live in
# admin/migrations/019_build_reader_grants.sql and 022_track_moves.sql: SELECT on
# energy_hour.artist and the view energy_hour.moved_track only.
import {
  to = scaleway_rdb_user.build_reader
  id = "fr-par/56a5d49a-7901-44ec-ba11-8eb9c798846f/energy_hour_artist_build_reader"
}

resource "random_password" "build_reader" {
  length           = 40
  special          = true
  override_special = "!"
  min_special      = 1
  min_numeric      = 1
  min_upper        = 1
  min_lower        = 1
}

resource "scaleway_rdb_user" "build_reader" {
  instance_id         = data.scaleway_rdb_instance.live.id
  name                = "energy_hour_artist_build_reader"
  password_wo         = random_password.build_reader.result
  password_wo_version = 1
  is_admin            = false

  lifecycle { ignore_changes = [password_wo_version] }
}

import {
  to = scaleway_rdb_privilege.build_reader
  id = "fr-par/56a5d49a-7901-44ec-ba11-8eb9c798846f/energy_hour/energy_hour_artist_build_reader"
}

# Scaleway reports this privilege as "custom" because migration 019 narrows the
# grants. Never let OpenTofu apply "readonly" here: Scaleway implements it as
# SELECT on every existing table, which would undo the migration.
resource "scaleway_rdb_privilege" "build_reader" {
  instance_id   = data.scaleway_rdb_instance.live.id
  user_name     = scaleway_rdb_user.build_reader.name
  database_name = scaleway_rdb_database.stats.name
  permission    = "readonly"

  lifecycle { ignore_changes = [permission] }
}
