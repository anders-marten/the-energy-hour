-- Smaller WebP renderings of a track's cover, for the Trakks mosaic: a
-- JSON array of {"key", "width"} (media-job, see COVER_VARIANT_WIDTHS).
-- NULL until media-job has made them; its backfill fills in published
-- tracks, so existing covers are converted without a separate script.
ALTER TABLE energy_hour.track ADD COLUMN IF NOT EXISTS cover_variants jsonb;
