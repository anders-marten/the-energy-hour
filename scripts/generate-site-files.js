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
// - sitemap.xml: the home page and every track page
// - llms.txt: a Markdown summary of the artist and tracks for AI assistants

const fs = require("fs");
const path = require("path");
const {
  escapeHtml,
  loadTracks,
  artistSchema,
  recordingSchema,
  renderSchemaScript
} = require("./generate-seo-content");
const {
  SITE_URL,
  ARTIST_NAME,
  ARTIST_PERSON,
  ARTIST_DESCRIPTION,
  ARTIST_SUMMARY,
  ARTIST_BIO,
  ARTIST_SAME_AS,
  trackSlugs,
  trackUrl
} = require("./site-content");

const distDir = path.resolve(__dirname, "..", "dist");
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

function absoluteUrl(value) {
  if (!value) return "";
  return /^https?:\/\//.test(value) ? value : `${SITE_URL}${value.startsWith("/") ? "" : "/"}${value}`;
}

function linkLabel(url) {
  const host = new URL(url).hostname;
  if (host.includes("spotify")) return "Spotify";
  if (host === "music.youtube.com") return "YouTube Music";
  if (host.endsWith("youtube.com")) return "YouTube";
  if (host.includes("soundcloud")) return "SoundCloud";
  if (host.includes("musicbrainz")) return "MusicBrainz";
  if (host.includes("wikidata")) return "Wikidata";
  return host;
}

function firstSentence(text) {
  const match = String(text || "").match(/^[\s\S]*?[.!?](\s|$)/);
  return (match ? match[0] : String(text || "")).trim();
}

function paragraphsHtml(text) {
  return String(text || "")
    .split(/\n\n+/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${escapeHtml(block).replace(/\n/g, "<br>")}</p>`)
    .join("\n      ");
}

function trackPage(track) {
  const slug = slugs.get(track.id);
  const url = trackUrl(slug);
  const title = `${track.title} – ${ARTIST_NAME}`;
  const description = track.teaser || firstSentence(track.story) || ARTIST_DESCRIPTION;
  const image = absoluteUrl(track.cover || track.thumbnail) || `${SITE_URL}/images/og-image-2.jpg`;
  const t = escapeHtml(title);
  const d = escapeHtml(description);
  const schema = renderSchemaScript([artistSchema(), recordingSchema(track, slug, { withLyrics: true })]);

  // No audio yet means the track is still "bearbetning pågår" (see
  // src/app.js's usesAudio()) - a legacy-imported or already-processed
  // track always has one by the time this runs at build time, but this
  // stays defensive rather than ever emitting a broken <audio> tag.
  const audioSection = track.audio
    ? `<audio controls preload="none" src="${escapeHtml(track.audio)}">Din webbläsare saknar stöd för ljuduppspelning. <a href="${escapeHtml(track.audio)}">Ladda ner ljudfilen</a>.</audio>`
    : `<p class="processing">Den här låten bearbetas fortfarande – kom tillbaka om en liten stund.</p>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${t}</title>
  <meta name="description" content="${d}">
  <link rel="canonical" href="${url}">
  <link rel="icon" href="/images/favicon.ico" sizes="any">
  <meta property="og:site_name" content="${escapeHtml(ARTIST_NAME)}">
  <meta property="og:type" content="music.song">
  <meta property="og:title" content="${t}">
  <meta property="og:description" content="${d}">
  <meta property="og:url" content="${url}">
  <meta property="og:image" content="${escapeHtml(image)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${t}">
  <meta name="twitter:description" content="${d}">
  <meta name="twitter:image" content="${escapeHtml(image)}">
  ${schema}
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; background: #050505; color: #eee; font: 16px/1.5 system-ui, sans-serif; }
    main { max-width: 640px; margin: 0 auto; padding: 32px 20px 64px; }
    .cover { display: block; width: 100%; max-width: 320px; height: auto; margin: 0 auto 24px; border-radius: 12px; }
    h1 { font-size: 1.6rem; margin: 0 0 4px; }
    .teaser { color: #bbb; margin: 0 0 24px; }
    audio { width: 100%; margin: 0 0 24px; }
    .processing { color: #f5c16c; margin: 0 0 24px; }
    h2 { font-size: 1.1rem; margin: 32px 0 8px; }
    .credits { color: #999; font-size: 0.9rem; }
    .back { display: inline-block; margin-top: 32px; color: #7fb0ff; }
  </style>
</head>
<body>
  <main>
    ${image ? `<img class="cover" src="${escapeHtml(image)}" alt="" width="480" height="480">` : ""}
    <h1>${escapeHtml(track.title)}</h1>
    ${track.teaser ? `<p class="teaser">${escapeHtml(track.teaser)}</p>` : ""}
    ${audioSection}
    ${track.story ? `<h2>Story</h2>\n      ${paragraphsHtml(track.story)}` : ""}
    ${track.lyricsText ? `<h2>Lyrics</h2>\n      ${paragraphsHtml(track.lyricsText)}` : ""}
    ${track.credits ? `<p class="credits">${escapeHtml(track.credits)}</p>` : ""}
    <a class="back" href="/">Lyssna i hela appen ↗</a>
  </main>
</body>
</html>
`;
}

let written = 0;
for (const track of tracks) {
  const dir = path.join(distDir, "tracks", slugs.get(track.id));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), trackPage(track));
  written += 1;
}

const sitemapUrls = [`${SITE_URL}/`, ...tracks.map((track) => trackUrl(slugs.get(track.id)))];
fs.writeFileSync(path.join(distDir, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapUrls.map((url) => `  <url><loc>${url}</loc></url>`).join("\n")}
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
  `— ${ARTIST_PERSON}`,
  "",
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

console.log(`Generated ${written} track pages, sitemap.xml (${sitemapUrls.length} URLs) and llms.txt.`);
