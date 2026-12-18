// Runs after `vite build`. Writes into dist/:
// - tracks/<slug>/index.html: a minimal, standalone content page (not the
//   app) - title, description, canonical URL, Open Graph tags, JSON-LD
//   (with lyrics), the cover, story/lyrics text, and a plain <audio>
//   element so it is fully readable and playable without any JS, then a
//   link back to the full app. Kept deliberately separate from the app
//   shell: no hashed JS/CSS bundle references, so it never goes stale
//   between deploys and stays simple to regenerate (see "Publicering" in
//   docs/TRACK_UPLOAD_PLAN.md for why a per-track rebuild step still only
//   happens at the next real site deploy, for now).
// - sitemap.xml: the home page and every track page with its cover
// - llms.txt: a Markdown summary of the artist and tracks for AI assistants

const fs = require("fs");
const path = require("path");
const {
  loadTracks,
  escapeHtml
} = require("./generate-seo-content");
const { absoluteUrl, trackPage } = require("./track-page");
const { coverSizes } = require("./cover-sizes");
const { movedTracks, movedPage } = require("./moved-tracks");
const {
  SITE_URL,
  SITE_BASE_PATH,
  ARTIST_NAME,
  ARTIST_PERSON,
  ARTIST_SUMMARY,
  ARTIST_BIO,
  ARTIST_SAME_AS,
  ARTIST,
  trackSlugs,
  trackUrl
} = require("./site-content");

const distDir = path.resolve(__dirname, "..", "dist");
if (SITE_BASE_PATH !== "/") {
  // These files belong at the existing The Energy Hour domain root.
  fs.rmSync(path.join(distDir, "robots.txt"), { force: true });
  fs.rmSync(path.join(distDir, "google40c3789bd923840a.html"), { force: true });
}
// Adds the commit the site was built from to the version line, so the live
// site shows which deploy it runs (GITHUB_SHA in CI, git locally).
function buildCommit() {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 7);
  try {
    return require("child_process").execSync("git rev-parse --short=7 HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return "";
  }
}
const commit = buildCommit();
const builtHtml = fs.readFileSync(path.join(distDir, "index.html"), "utf8");
const baseHtml = commit
  ? builtHtml.replace(/(<p class="app-version">Version [^<]+)<\/p>/, `$1 · ${commit}</p>`)
  : builtHtml;
fs.writeFileSync(path.join(distDir, "index.html"), baseHtml);
const tracks = loadTracks();
const slugs = trackSlugs(tracks);

function linkLabel(url) {
  const host = new URL(url).hostname;
  if (host.includes("spotify")) return "Spotify";
  if (host === "music.youtube.com") return "YouTube Music";
  if (host.endsWith("youtube.com")) return new URL(url).pathname.startsWith("/channel/") ? "YouTube channel" : "YouTube";
  if (host.includes("soundcloud")) return "SoundCloud";
  if (host.includes("musicbrainz")) return "MusicBrainz";
  if (host.includes("wikidata")) return "Wikidata";
  return host;
}

// The app's listening counter, inlined in every track page so a listen there
// counts the same way. It only sends from the live sites: local and preview
// builds are served from other origins.
const listeningScript = fs.readFileSync(path.join(__dirname, "../src/listening-stats.js"), "utf8")
  .replace(/^export /gm, "")
  .replace("import.meta.env.VITE_STATS_URL", "['https://trakks.org', 'https://the-energy-hour.com'].includes(location.origin) ? 'https://stats.the-energy-hour.com' : ''");
if (/\bimport\b/.test(listeningScript.replace(/^\s*\/\/.*$/gm, ""))) throw new Error("src/listening-stats.js cannot be inlined in track pages.");

let written = 0;
async function writeTrackPages() {
  const sizes = await coverSizes(tracks.map((track) => track.cover || track.thumbnail));
  for (const track of tracks) {
    const slug = slugs.get(track.id);
    const dir = path.join(distDir, "tracks", slug);
    fs.mkdirSync(dir, { recursive: true });
    const neighbour = (other) => other && { title: other.title, slug: slugs.get(other.id), image: other.thumbnail || other.cover };
    const index = tracks.indexOf(track);
    fs.writeFileSync(path.join(dir, "index.html"), trackPage(track, {
      slug,
      lyricsText: track.lyricsText,
      coverSize: sizes.get(track.cover || track.thumbnail),
      listeningScript,
      previous: neighbour(tracks[index - 1]),
      next: neighbour(tracks[index + 1]),
      // Six more nearby tracks in playlist order (past the previous and next
      // ones), so every page links onward to a different handful.
      more: [2, -2, 3, -3, 4, -4].map((step) => tracks[index + step]).filter(Boolean)
        .map((other) => ({ title: other.title, slug: slugs.get(other.id) }))
    }));
    written += 1;
  }
}

// Old addresses of tracks that now belong to another artist, unless a track
// here has taken the address since.
const taken = new Set(slugs.values());
const moved = movedTracks();
for (const track of moved.filter(({ slug }) => !taken.has(slug))) {
  const dir = path.join(distDir, "tracks", track.slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), movedPage(track));
}

// lastmod: a track page's release date, and for the home page the newest
// release (the page changes when a track is added). Left out when unknown.
const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value || "");
const releaseDate = (track) => (isDate(track.release?.date) ? track.release.date : "");
const newestRelease = tracks.map(releaseDate).filter(Boolean).sort().pop() || "";
const sitemapEntries = [
  [`${SITE_URL}/`, newestRelease, ""],
  ...tracks.map((track) => [trackUrl(slugs.get(track.id)), releaseDate(track), absoluteUrl(track.cover || track.thumbnail)])
];
const sitemapUrls = sitemapEntries.map(([url]) => url);
fs.writeFileSync(path.join(distDir, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${sitemapEntries.map(([url, date, image]) => `  <url><loc>${url}</loc>${date ? `<lastmod>${date}</lastmod>` : ""}${image ? `<image:image><image:loc>${escapeHtml(image)}</image:loc></image:image>` : ""}</url>`).join("\n")}
</urlset>
`);

const llms = [
  `# ${ARTIST_NAME}`,
  "",
  `> ${ARTIST_SUMMARY}`,
  "",
  "## About",
  "",
  ...ARTIST_BIO.flatMap((text) => [text, ""]),
  ...(ARTIST_PERSON ? [`— ${ARTIST_PERSON}`, ""] : []),
  "## Links",
  "",
  `- [Website](${SITE_URL}/)`,
  ...ARTIST_SAME_AS.map((url) => `- [${linkLabel(url)}](${url})`),
  `- [Playlist data (JSON)](${SITE_URL}/playlist.json): every track with title, teaser, story, lyrics path, credits, audio URL and duration`,
  "",
  "## Tracks",
  "",
  ...tracks.map((track) => `- [${track.title}](${trackUrl(slugs.get(track.id))})${track.teaser ? `: ${track.teaser}` : ""}`),
  ""
].join("\n");
fs.writeFileSync(path.join(distDir, "llms.txt"), llms);

// On the artist's own domain (the root build, e.g. the-energy-hour.com) the
// home page is the same artist page as on Trakks (the mosaic and its player,
// admin/scripts/trakks-directory-page.js), with the domain as its canonical.
// It replaces the app's index.html; the track pages, sitemap and llms.txt
// above stay as they are. Trakks builds (base path /<slug>/) skip this.
async function writeDomainPage() {
  if (SITE_BASE_PATH !== "/") return false;
  const { normalizeTracks, renderDirectoryPage, HOME_FONTS } = await import("../admin/scripts/trakks-directory-page.js");
  const site = `${SITE_URL}/`;
  const artist = {
    slug: ARTIST.slug,
    name: ARTIST_NAME,
    href: "/",
    site,
    tagline: null,
    bio: ARTIST_BIO.join("\n\n"),
    summary: ARTIST.description || ARTIST_SUMMARY,
    links: ARTIST_SAME_AS,
    genres: ARTIST.genres || [],
    person: ARTIST_PERSON || null,
    location: ARTIST.location || null,
    label: ARTIST.label || null,
    accent: ARTIST.accentColor || null,
    // The artist's wide share image, e.g. /images/og-image-2.jpg.
    ogImage: ARTIST.ogImage ? new URL(ARTIST.ogImage, site).href : null
  };
  const playlist = JSON.parse(fs.readFileSync(path.resolve(__dirname, "..", "public", "playlist.json"), "utf8"));
  artist.tracks = normalizeTracks(playlist, artist, ARTIST.mediaBaseUrl);
  const html = await renderDirectoryPage([artist], artist.slug, {
    domain: true,
    moved,
    icons: { icon32: "/images/favicon-32.png", icon192: "/images/icon-192.png", apple: "/images/icon-180.png" }
  });
  fs.writeFileSync(path.join(distDir, "index.html"), html);
  // The page's self-hosted fonts are referenced from the site root.
  for (const font of HOME_FONTS) {
    fs.copyFileSync(path.resolve(__dirname, "..", "src", "fonts", font), path.join(distDir, font));
  }
  return true;
}

writeTrackPages().then(writeDomainPage).then((domainPage) => {
  console.log(`Generated ${written} track pages, sitemap.xml (${sitemapUrls.length} URLs), llms.txt${domainPage ? " and the domain's artist page" : ""}.`);
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
