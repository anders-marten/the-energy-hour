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
//
// It also writes public/content-version.txt: a SHA-256 over the playlist
// and every lyrics file, served with the site. Trakks builds also include
// their artist configuration. The scheduled run in
// .github/workflows/deploy.yml calls this script with --fingerprint (which
// only prints that hash, writing nothing) and rebuilds the site when the
// published data no longer matches what the live site was built from, so
// track pages, sitemap.xml and llms.txt follow admin edits on their own.
const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");

const { ARTIST, PLAYLIST_PATH, SITE_HOME_URL, lyricsFilePath } = require("./site-content");
const { movedTracks } = require("./moved-tracks");

const DATA_BASE_URL = process.env.PLAYLIST_DATA_BASE_URL || ARTIST.playlistDataUrl;
const publicDir = path.join(__dirname, "..", "public");

async function fetchText(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} -> HTTP ${response.status}`);
  return response.text();
}

// The playlist and its lyrics files, exactly as the build uses them.
async function collect() {
  // NFC: playlists written before the admin composed its text can hold an å
  // as "a" plus a combining ring, which the web fonts do not cover.
  const playlistText = (await fetchText(`${DATA_BASE_URL}/${PLAYLIST_PATH}`)).normalize("NFC");
  const tracks = JSON.parse(playlistText);
  if (!Array.isArray(tracks)) throw new Error("playlist.json must contain an array.");
  const lyrics = [];
  for (const track of tracks) {
    const pointer = typeof track.lyrics === "string" ? track.lyrics.trim() : "";
    if (!pointer) continue;
    const file = lyricsFilePath(pointer);
    if (file) lyrics.push({ file, text: (await fetchText(pointer)).normalize("NFC") });
  }
  return { playlistText, tracks, lyrics };
}

function fingerprint({ playlistText, lyrics }) {
  const hash = createHash("sha256").update(playlistText);
  for (const { file, text } of lyrics) hash.update(`\0${file}\0${text}`);
  // Keep the published The Energy Hour digest compatible. For Trakks
  // artists, rendered profile or path changes can also trigger a rebuild.
  if (ARTIST.slug !== "the-energy-hour") {
    hash.update("\0artist-profile\0").update(JSON.stringify({ artist: ARTIST, site: SITE_HOME_URL, playlist: PLAYLIST_PATH }));
  }
  // A track that moved away again only changes where its old page leads.
  const moved = movedTracks();
  if (moved.length) hash.update("\0moved-tracks\0").update(JSON.stringify(moved));
  return hash.digest("hex");
}

async function main() {
  const data = await collect();
  const version = fingerprint(data);
  if (process.argv.includes("--fingerprint")) {
    console.log(version);
    return;
  }

  fs.writeFileSync(path.join(publicDir, "playlist.json"), data.playlistText);
  // Vite copies all of public/. Remove generated lyrics from previous
  // builds before copying the current artist's lyrics.
  fs.rmSync(path.join(publicDir, "lyrics"), { recursive: true, force: true });
  for (const directory of fs.readdirSync(publicDir, { withFileTypes: true })) {
    if (directory.isDirectory() && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(directory.name)) {
      fs.rmSync(path.join(publicDir, directory.name, "lyrics"), { recursive: true, force: true });
    }
  }
  for (const { file, text } of data.lyrics) {
    const destination = path.join(publicDir, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, text);
  }
  fs.writeFileSync(path.join(publicDir, "content-version.txt"), `${version}\n`);

  console.log(`Fetched playlist.json (${data.tracks.length} tracks) and ${data.lyrics.length} lyrics files from ${DATA_BASE_URL} (content ${version.slice(0, 12)})`);
}

main().catch((error) => {
  console.error("Failed to fetch playlist data:", error.message);
  process.exit(1);
});
