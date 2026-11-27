// Fetches the published playlist and lyrics from object storage into
// public/ before the rest of the build runs. playlist.json and lyrics are
// mutable data (edited via admin), so they are no longer tracked in Git.
// public/playlist.json and public/lyrics/ are gitignored and regenerated
// by this script on every build and every `npm run dev`.
//
// All 64 original tracks are now PostgreSQL rows too (imported once with
// admin/scripts/import-legacy-tracks.js from scripts/legacy-playlist/,
// which stays around as that import's source) and get published to the
// bucket by media-job's regular publish pass - the same path every track
// created through admin goes through, with no separate publish script.
//
// playlist.json itself is fetched from the bucket's own S3 endpoint rather
// than the media.the-energy-hour.com CDN domain, so the build always sees
// the latest published data rather than a cached edge response. Lyrics are
// fetched from whatever absolute media.the-energy-hour.com URL each track
// points at (the same URL the browser itself fetches at runtime - see
// src/app.js - just resolved here too, for the SEO-generated static HTML).
const fs = require("fs");
const path = require("path");

const DATA_BASE_URL = process.env.PLAYLIST_DATA_BASE_URL || "https://s3.fr-par.scw.cloud/the-energy-hour-media";
const publicDir = path.join(__dirname, "..", "public");

async function fetchText(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} -> HTTP ${response.status}`);
  return response.text();
}

async function main() {
  const playlistText = await fetchText(`${DATA_BASE_URL}/playlist.json`);
  const tracks = JSON.parse(playlistText);
  if (!Array.isArray(tracks)) throw new Error("playlist.json must contain an array.");

  fs.writeFileSync(path.join(publicDir, "playlist.json"), playlistText);

  const lyricsDir = path.join(publicDir, "lyrics");
  fs.rmSync(lyricsDir, { recursive: true, force: true });
  fs.mkdirSync(lyricsDir, { recursive: true });

  let fetched = 0;
  for (const track of tracks) {
    const pointer = typeof track.lyrics === "string" ? track.lyrics.trim() : "";
    if (!pointer) continue;
    let url;
    try { url = new URL(pointer); } catch { continue; }
    if (!url.pathname.startsWith("/lyrics/") || path.extname(url.pathname) !== ".txt") continue;
    const text = await fetchText(pointer);
    fs.writeFileSync(path.join(publicDir, url.pathname.replace(/^\//, "")), text);
    fetched++;
  }

  console.log(`Fetched playlist.json (${tracks.length} tracks) and ${fetched} lyrics files from ${DATA_BASE_URL}`);
}

main().catch((error) => {
  console.error("Failed to fetch playlist data:", error.message);
  process.exit(1);
});
