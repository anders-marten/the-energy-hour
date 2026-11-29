// Dependency-free shared renderer for one standalone track page.
// It expects all mutable track data to be passed in; it never reads files or
// resolves content through the build-time filesystem.
const {
  SITE_URL,
  ARTIST_NAME,
  ARTIST_PERSON,
  ARTIST_LOCATION,
  ARTIST_DESCRIPTION,
  ARTIST_SUMMARY,
  ARTIST_SAME_AS,
  trackUrl,
  isoDuration
} = require("./site-content");

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function absoluteUrl(value) {
  if (!value) return "";
  return /^https?:\/\//.test(value) ? value : `${SITE_URL}${value.startsWith("/") ? "" : "/"}${value}`;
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

function artistSchema() {
  return {
    "@type": "MusicGroup",
    "@id": `${SITE_URL}/#artist`,
    name: ARTIST_NAME,
    url: SITE_URL,
    description: ARTIST_SUMMARY,
    genre: ["Electronic", "Synth", "Funk", "Pop", "Rave"],
    foundingLocation: { "@type": "Place", name: ARTIST_LOCATION },
    member: { "@type": "Person", name: ARTIST_PERSON },
    sameAs: ARTIST_SAME_AS
  };
}

function recordingSchema(track, slug, lyricsText) {
  const recording = {
    "@type": "MusicRecording",
    "@id": `${trackUrl(slug)}#recording`,
    name: track.title,
    url: trackUrl(slug),
    byArtist: { "@id": `${SITE_URL}/#artist` }
  };
  const duration = isoDuration(track.duration);
  if (duration) recording.duration = duration;
  if (track.teaser) recording.description = track.teaser;
  const image = absoluteUrl(track.cover || track.thumbnail);
  if (image) recording.image = image;
  if (track.audio) {
    recording.audio = {
      "@type": "AudioObject",
      contentUrl: track.audio,
      encodingFormat: track.audio.endsWith(".mp3") ? "audio/mpeg" : "audio/mp4",
      ...(duration ? { duration } : {})
    };
  }
  if (track.credits) recording.creditText = track.credits;
  const release = track.release;
  if (release) {
    if (release.isrc) recording.isrcCode = release.isrc;
    if (release.date) recording.datePublished = release.date;
    recording.inAlbum = {
      "@type": "MusicAlbum",
      name: track.title,
      ...(release.type ? { albumReleaseType: `https://schema.org/${release.type}Release` } : {}),
      byArtist: { "@id": `${SITE_URL}/#artist` },
      ...(release.date ? { datePublished: release.date } : {}),
      albumRelease: {
        "@type": "MusicRelease",
        name: track.title,
        ...(release.date ? { datePublished: release.date } : {}),
        ...(release.label ? { recordLabel: { "@type": "Organization", name: release.label } } : {}),
        ...(release.barcode ? { gtin: release.barcode } : {}),
        ...(track.links?.musicbrainz ? { sameAs: track.links.musicbrainz } : {})
      }
    };
  }
  if (lyricsText) {
    recording.recordingOf = {
      "@type": "MusicComposition",
      name: track.title,
      lyrics: { "@type": "CreativeWork", text: lyricsText }
    };
  }
  const links = track.links || {};
  const sameAs = [links.soundcloud, links.spotify, links.appleMusic, links.youtube, links.tidal, links.musicbrainz].filter((link) => /^https:\/\//.test(link || ""));
  if (sameAs.length) recording.sameAs = sameAs;
  return recording;
}

// Where the track can also be heard, in the order shown on the page.
const LISTEN_LINKS = [
  ["spotify", "Spotify"],
  ["appleMusic", "Apple Music"],
  ["youtube", "YouTube"],
  ["soundcloud", "SoundCloud"],
  ["tidal", "TIDAL"],
  ["musicbrainz", "MusicBrainz"]
];

function listenLinksHtml(links = {}) {
  const items = LISTEN_LINKS
    .filter(([key]) => /^https:\/\//.test(links[key] || ""))
    .map(([key, label]) => `<li><a href="${escapeHtml(links[key])}" rel="noopener">${label}</a></li>`);
  return items.length ? `<h2>Listen on</h2>\n    <ul class="listen">${items.join("")}</ul>` : "";
}

// Links to the neighbouring tracks (in the app's playlist order), so every
// track page is reachable from the others and not only via the sitemap, and
// a listener who lands here sees right away that there is more to hear.
function trackNavHtml(previous, next) {
  if (!previous && !next) return "";
  const link = (item, rel, label) => {
    if (!item) return "<span></span>";
    const art = absoluteUrl(item.image);
    return `<a class="track-card" rel="${rel}" href="${escapeHtml(trackUrl(item.slug))}">`
      + (art ? `<img src="${escapeHtml(art)}" alt="" width="56" height="56" loading="lazy">` : `<span class="no-art"></span>`)
      + `<span><small>${label}</small><strong>${escapeHtml(item.title)}</strong></span></a>`;
  };
  return `<nav class="tracks" aria-label="More tracks">${link(previous, "prev", "← Previous track")}${link(next, "next", "Next track →")}</nav>`;
}

function openAppHtml(track) {
  const href = track.id ? `/?track=${encodeURIComponent(track.id)}` : "/";
  return `<a class="open-app" href="${escapeHtml(href)}"><strong>Open in the app</strong><small>Every track, with stories and lyrics</small></a>`;
}

function renderSchemaScript(graph) {
  return `<script id="music-schema" type="application/ld+json">
${JSON.stringify({ "@context": "https://schema.org", "@graph": graph }, null, 2)}
  </script>`;
}

function trackPage(track, { slug, lyricsText = track.lyricsText || "", previous = null, next = null } = {}) {
  if (!slug) throw new Error("trackPage requires an explicit slug.");
  const url = trackUrl(slug);
  const title = `${track.title} – ${ARTIST_NAME}`;
  const description = track.teaser || firstSentence(track.story) || ARTIST_DESCRIPTION;
  const image = absoluteUrl(track.cover || track.thumbnail) || `${SITE_URL}/images/og-image-2.jpg`;
  const t = escapeHtml(title);
  const d = escapeHtml(description);
  // The cover colour the media job derives (see pickCoverColor in
  // media-job/src/service.js), as the same soft glow the app's player panel
  // uses; tracks without one keep the plain dark background.
  const glow = /^#[0-9a-f]{6}$/.test(track.color || "") ? track.color : "#26222d";
  const schema = renderSchemaScript([artistSchema(), recordingSchema(track, slug, lyricsText)]);

  const audioSection = track.audio
    ? `<audio controls preload="none" src="${escapeHtml(track.audio)}">Your browser cannot play audio. <a href="${escapeHtml(track.audio)}">Download the audio file</a>.</audio>`
    : `<p class="processing">This track is still being processed. Please check back shortly.</p>`;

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
    body { margin: 0; min-height: 100vh; background: #050505 radial-gradient(130% 900px at 50% 0%, ${glow} 0%, ${glow} 20%, #050505 75%) no-repeat; color: #eee; font: 16px/1.5 system-ui, sans-serif; }
    main { max-width: 640px; margin: 0 auto; padding: 32px 20px 64px; }
    .cover { display: block; width: 100%; max-width: 320px; height: auto; margin: 0 auto 24px; border-radius: 12px; }
    h1 { font-size: 1.6rem; margin: 0 0 4px; }
    .teaser { color: #bbb; margin: 0 0 24px; }
    audio { width: 100%; margin: 0 0 24px; }
    .processing { color: #f5c16c; margin: 0 0 24px; }
    h2 { font-size: 1.1rem; margin: 32px 0 8px; }
    .credits { color: #999; font-size: 0.9rem; }
    a { color: #7fb0ff; }
    .listen { display: flex; flex-wrap: wrap; gap: 8px 20px; margin: 0; padding: 0; list-style: none; }
    .tracks { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 0 0 8px; }
    .track-card { display: flex; align-items: center; gap: 12px; min-width: 0; padding: 10px; border-radius: 14px; background: rgb(255 255 255 / 7%); color: #f8f5ef; text-decoration: none; }
    .track-card:hover { background: rgb(255 255 255 / 12%); }
    .track-card[rel="next"] { flex-direction: row-reverse; text-align: right; }
    .track-card img, .track-card .no-art { flex: 0 0 56px; width: 56px; height: 56px; border-radius: 8px; object-fit: cover; background: #26222d; }
    .track-card > span { min-width: 0; }
    .track-card small { display: block; color: #ffa733; font-size: 0.8rem; }
    .track-card strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    @media (max-width: 420px) { .tracks { grid-template-columns: 1fr; } .track-card[rel="next"] { flex-direction: row; text-align: left; } }
    .open-app { display: block; margin: 0 0 12px; padding: 14px 20px; border-radius: 16px; background: #ffa733; color: #1b1110; text-align: center; text-decoration: none; }
    .open-app strong { display: block; font-size: 1.05rem; }
    .open-app small { display: block; font-size: 0.85rem; opacity: 0.8; }
    .open-app:hover { background: #ffb95c; }
  </style>
</head>
<body>
  <main>
    ${image ? `<img class="cover" src="${escapeHtml(image)}" alt="" width="480" height="480">` : ""}
    <h1>${escapeHtml(track.title)}</h1>
    ${track.teaser ? `<p class="teaser">${escapeHtml(track.teaser)}</p>` : ""}
    ${audioSection}
    ${openAppHtml(track)}
    ${trackNavHtml(previous, next)}
    ${track.story ? `<h2>Story</h2>\n      ${paragraphsHtml(track.story)}` : ""}
    ${lyricsText ? `<h2>Lyrics</h2>\n      ${paragraphsHtml(lyricsText)}` : ""}
    ${track.credits ? `<p class="credits">${escapeHtml(track.credits)}</p>` : ""}
    ${listenLinksHtml(track.links)}
  </main>
</body>
</html>
`;
}

module.exports = { escapeHtml, paragraphsHtml, trackPage };
