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
  const sameAs = [links.soundcloud, links.spotify, links.appleMusic, links.tidal, links.musicbrainz].filter(Boolean);
  if (sameAs.length) recording.sameAs = sameAs;
  return recording;
}

function renderSchemaScript(graph) {
  return `<script id="music-schema" type="application/ld+json">
${JSON.stringify({ "@context": "https://schema.org", "@graph": graph }, null, 2)}
  </script>`;
}

function trackPage(track, { slug, lyricsText = track.lyricsText || "" } = {}) {
  if (!slug) throw new Error("trackPage requires an explicit slug.");
  const url = trackUrl(slug);
  const title = `${track.title} – ${ARTIST_NAME}`;
  const description = track.teaser || firstSentence(track.story) || ARTIST_DESCRIPTION;
  const image = absoluteUrl(track.cover || track.thumbnail) || `${SITE_URL}/images/og-image-2.jpg`;
  const t = escapeHtml(title);
  const d = escapeHtml(description);
  const schema = renderSchemaScript([artistSchema(), recordingSchema(track, slug, lyricsText)]);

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
    ${lyricsText ? `<h2>Lyrics</h2>\n      ${paragraphsHtml(lyricsText)}` : ""}
    ${track.credits ? `<p class="credits">${escapeHtml(track.credits)}</p>` : ""}
    <a class="back" href="/">Lyssna i hela appen ↗</a>
  </main>
</body>
</html>
`;
}

module.exports = { escapeHtml, paragraphsHtml, trackPage };
