-- Composes text to Unicode NFC. An å typed on a Mac (or taken from a macOS
-- file name) can be stored as "a" plus a combining ring. The web fonts' Latin
-- subset does not cover the ring, so pages fetched the extended subsets too
-- and drew it in a fallback font. The admin now composes text when it is
-- saved (admin/src/service.js, artist-profile.js); this fixes what is already
-- stored. Slugs are unaffected: slugify() decomposes and drops the marks.
UPDATE energy_hour.track SET
  title = normalize(title, NFC),
  teaser = normalize(teaser, NFC),
  story = normalize(story, NFC),
  lyrics = normalize(lyrics, NFC),
  credits = normalize(credits, NFC)
WHERE title IS NOT NFC NORMALIZED
   OR teaser IS NOT NFC NORMALIZED
   OR story IS NOT NFC NORMALIZED
   OR lyrics IS NOT NFC NORMALIZED
   OR credits IS NOT NFC NORMALIZED;

UPDATE energy_hour.track_release SET label = normalize(label, NFC)
WHERE label IS NOT NFC NORMALIZED;

UPDATE energy_hour.artist SET
  name = normalize(name, NFC),
  tagline = normalize(tagline, NFC),
  bio = normalize(bio, NFC)
WHERE name IS NOT NFC NORMALIZED
   OR tagline IS NOT NFC NORMALIZED
   OR bio IS NOT NFC NORMALIZED;
