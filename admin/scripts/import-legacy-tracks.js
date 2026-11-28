// One-time migration: imports the 64 legacy tracks from
// scripts/legacy-playlist/playlist.json into the PostgreSQL data model, so
// they are managed the same way as every track created through admin -
// see README.md's roadmap and docs/TRACK_UPLOAD_PLAN.md.
//
// Tracks are inserted with status='ready' and their already-known object
// keys (the audio/cover/thumbnail files already exist, or will once
// scripts/upload-audio.py and scripts/upload-images.py have been run - see
// their own docs). media-job's regular publishReadyTracks pass then picks
// them up on its next scheduled run exactly like any other track: it
// builds their playlist.json entry, validates it against the schema,
// uploads their lyrics, and marks them 'published'. Nothing here writes to
// the media bucket directly, and nothing here is media-job-specific.
//
// Slugs are recomputed with the exact same slugify() the site's build uses
// (scripts/site-content.js), not the legacy lyrics/cover filenames (which
// are sometimes shared between variants of the same song, e.g. a holiday
// edit reusing the original's lyrics) - this keeps the live /tracks/<slug>/
// URLs unchanged.
//
// Safe to re-run: existing rows are left untouched (ON CONFLICT DO NOTHING),
// so it never overwrites an edit made through admin after the import.
//
// Usage:
//   node admin/scripts/import-legacy-tracks.js [--dry-run]
import pg from "pg";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.join(import.meta.dirname, "..", "..");
const { slugify } = require(path.join(ROOT, "scripts", "site-content.js"));

const MEDIA_BASE = "https://media.the-energy-hour.com";

function objectKey(url) {
  if (!url) return null;
  return url.startsWith(`${MEDIA_BASE}/`) ? url.slice(MEDIA_BASE.length + 1) : null;
}

function lyricsText(track) {
  const pointer = (track.lyrics || "").trim();
  if (!pointer) return null;
  const url = new URL(pointer);
  const legacyPath = path.join(ROOT, "scripts", "legacy-playlist", url.pathname.replace(/^\//, ""));
  return readFileSync(legacyPath, "utf8").trim();
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const tracks = JSON.parse(readFileSync(path.join(ROOT, "scripts", "legacy-playlist", "playlist.json"), "utf8"));

  const pool = new pg.Pool({
    connectionString: process.env.ADMIN_DATABASE_URL,
    ssl: process.env.ADMIN_DATABASE_SSL === "off" ? false : {
      rejectUnauthorized: true,
      ...(process.env.ADMIN_DATABASE_CA ? { ca: process.env.ADMIN_DATABASE_CA.replace(/\\n/g, "\n") } : {})
    }
  });

  let imported = 0;
  let skipped = 0;
  try {
    for (const track of tracks) {
      const slug = slugify(track.title) || track.id;
      const release = track.release || {};
      const links = Object.entries(track.links || {}).filter(([, url]) => url);

      if (dryRun) {
        console.log(`would import ${track.id} (slug=${slug})`);
        continue;
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await client.query(
          `INSERT INTO energy_hour.track
             (id, title, slug, teaser, story, lyrics, credits, duration_seconds,
              cover_object_key, thumbnail_object_key, audio_object_key,
              status, featured, published_at, submitted_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'ready',$12,now(),now())
           ON CONFLICT (id) DO NOTHING`,
          [
            track.id, track.title, slug, track.teaser || null, track.story || null,
            lyricsText(track), track.credits || null, track.duration || null,
            objectKey(track.cover), objectKey(track.thumbnail), objectKey(track.audio),
            Boolean(track.featured)
          ]
        );
        if (result.rowCount === 0) {
          await client.query("ROLLBACK");
          skipped++;
          console.log(`skip  ${track.id} (already in the database)`);
          continue;
        }

        await client.query(
          `INSERT INTO energy_hour.track_release (track_id, release_type, release_date, label, isrc, barcode)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [track.id, release.type || null, release.date || null, release.label || null, release.isrc || null, release.barcode || null]
        );
        for (const [platform, url] of links) {
          await client.query(
            "INSERT INTO energy_hour.track_link(track_id,platform,url) VALUES($1,$2,$3)",
            [track.id, platform, url]
          );
        }
        await client.query(
          "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'import-legacy-track',$2)",
          [randomUUID(), track.id]
        );
        await client.query("COMMIT");
        imported++;
        console.log(`put   ${track.id} (slug=${slug})`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }
  } finally {
    await pool.end();
  }

  console.log(`${dryRun ? "Would import" : "Imported"} ${dryRun ? tracks.length : imported} tracks${dryRun ? "" : `, skipped ${skipped} already present`}.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
