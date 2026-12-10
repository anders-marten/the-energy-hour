# The read-only role CI uses to list and build enabled artists
# (GitHub secret ARTIST_PROFILE_DATABASE_URL). It was created outside OpenTofu
# on 2026-11-29 and imported here. No password is set in code, so OpenTofu never
# changes the one stored in that secret. Its table grants live in
# admin/migrations/019_build_reader_grants.sql: SELECT on energy_hour.artist only.
import {
  to = scaleway_rdb_user.build_reader
  id = "fr-par/56a5d49a-7901-44ec-ba11-8eb9c798846f/energy_hour_artist_build_reader"
}

resource "scaleway_rdb_user" "build_reader" {
  instance_id = data.scaleway_rdb_instance.live.id
  name        = "energy_hour_artist_build_reader"
  is_admin    = false
}

import {
  to = scaleway_rdb_privilege.build_reader
  id = "fr-par/56a5d49a-7901-44ec-ba11-8eb9c798846f/energy_hour/energy_hour_artist_build_reader"
}

resource "scaleway_rdb_privilege" "build_reader" {
  instance_id   = data.scaleway_rdb_instance.live.id
  user_name     = scaleway_rdb_user.build_reader.name
  database_name = scaleway_rdb_database.stats.name
  permission    = "readonly"
}
