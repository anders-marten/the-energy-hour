-- The 64 legacy tracks were imported (admin/scripts/import-legacy-tracks.js)
-- before 004 added submitted_at, so they are published but have no
-- submitted_at. Admin treats submitted_at as "published": without it their
-- title/slug are editable (breaking live /tracks/<slug>/ URLs), they show
-- as "Utkast", and deleting one would not remove it from playlist.json.
-- Every track that is ready or published got there through a submit (or
-- the import, which stands in for one), so it counts as submitted.
UPDATE energy_hour.track
   SET submitted_at = coalesce(published_at, updated_at, created_at)
 WHERE submitted_at IS NULL
   AND status IN ('ready', 'published');
