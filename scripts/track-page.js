// Dependency-free shared renderer for one standalone track page.
// It expects all mutable track data to be passed in; it never reads files or
// resolves content through the build-time filesystem.
const {
  ARTIST,
  SITE_URL,
  SITE_HOME_URL,
  SITE_BASE_PATH,
  ARTIST_NAME,
  ARTIST_PERSON,
  ARTIST_LOCATION,
  ARTIST_DESCRIPTION,
  ARTIST_SUMMARY,
  ARTIST_SAME_AS,
  trackUrl,
  isoDuration
} = require("./site-content");

// An artist's own domain has its own icon; pages on trakks.org use Trakks'.
const FAVICON = SITE_BASE_PATH === "/"
  ? '<link rel="icon" href="/images/favicon.ico" sizes="any">'
  : '<link rel="icon" href="/trakks-shards-favicon-32.png" sizes="32x32" type="image/png">';

// The artist's accent colour, validated so it is safe inside CSS and JS.
const hexColour = (value, fallback) => (/^#[0-9a-f]{6}$/i.test(value || "") ? value : fallback);
const ACCENT = hexColour(ARTIST.accentColor, "#f8f5ef");
const ACCENT_HOVER = hexColour(ARTIST.accentHoverColor, ACCENT);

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

// The lyrics' language, from common words: "sv" for Swedish lyrics, else
// "en". The track data has no language field, and the stories are in English
// either way, so only the lyrics (and the composition) are marked with it.
const SWEDISH_WORDS = new Set("och jag du det inte är en att på som med för har vi min mig dig vad när hem kommer ska kan".split(" "));
const ENGLISH_WORDS = new Set("the and you to it my me of in is i a your we on that be".split(" "));
function lyricsLanguage(text) {
  let swedish = 0;
  let english = 0;
  for (const word of String(text || "").toLowerCase().match(/[a-zåäö]+/g) || []) {
    if (SWEDISH_WORDS.has(word)) swedish += 1;
    if (ENGLISH_WORDS.has(word)) english += 1;
  }
  return swedish >= 10 && swedish > 2 * english ? "sv" : "en";
}

// The record label. The artist's own label (artist.json "label") gets a
// stable @id on the artist's site and its MusicBrainz link, so every release
// points at the same organisation; any other label is named only.
function labelSchema(name) {
  const own = ARTIST.label;
  if (!own || String(name).toLowerCase() !== String(own.name).toLowerCase()) return { "@type": "Organization", name };
  return { "@type": "Organization", "@id": `${SITE_URL}/#label`, name: own.name, ...(own.sameAs?.length ? { sameAs: own.sameAs } : {}) };
}

function artistSchema() {
  return {
    "@type": "MusicGroup",
    "@id": `${SITE_URL}/#artist`,
    name: ARTIST_NAME,
    url: SITE_HOME_URL,
    description: ARTIST_SUMMARY,
    genre: ARTIST.genres,
    foundingLocation: ARTIST_LOCATION ? { "@type": "Place", name: ARTIST_LOCATION } : undefined,
    member: ARTIST_PERSON ? { "@type": "Person", name: ARTIST_PERSON } : undefined,
    sameAs: ARTIST_SAME_AS
  };
}

// What the cover is called wherever it is shown, for image search too.
const coverAlt = (title) => `${title} – ${ARTIST_NAME}, cover art`;

// The cover with who made it and who holds the rights, which Google can show
// next to it in image search. The size is left out when it is not known.
function coverSchema(track, slug, image, size) {
  return {
    "@type": "ImageObject",
    "@id": `${trackUrl(slug)}#cover`,
    url: image,
    contentUrl: image,
    caption: coverAlt(track.title),
    ...(size ? { width: size.width, height: size.height } : {}),
    // Google takes only a Person or an Organization here; a MusicGroup is an
    // Organization in schema.org, so the artist keeps the same @id.
    creator: { "@type": "Organization", "@id": `${SITE_URL}/#artist`, name: ARTIST_NAME },
    creditText: ARTIST_NAME,
    copyrightNotice: `© ${ARTIST_NAME}`
  };
}

function recordingSchema(track, slug, lyricsText, coverSize) {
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
  if (image) recording.image = coverSchema(track, slug, image, coverSize);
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
      // schema.org has no release type for a remix, only a production type,
      // and neither for a version.
      ...(release.type === "Remix" ? { albumProductionType: "https://schema.org/RemixAlbum" }
        : release.type && release.type !== "Version" ? { albumReleaseType: `https://schema.org/${release.type}Release` } : {}),
      byArtist: { "@id": `${SITE_URL}/#artist` },
      ...(release.date ? { datePublished: release.date } : {}),
      albumRelease: {
        "@type": "MusicRelease",
        name: track.title,
        ...(release.date ? { datePublished: release.date } : {}),
        ...(release.label ? { recordLabel: labelSchema(release.label) } : {}),
        ...(release.barcode ? { gtin: release.barcode } : {}),
        ...(track.links?.musicbrainz ? { sameAs: track.links.musicbrainz } : {})
      }
    };
  }
  if (lyricsText) {
    recording.recordingOf = {
      "@type": "MusicComposition",
      name: track.title,
      inLanguage: lyricsLanguage(lyricsText),
      lyrics: { "@type": "CreativeWork", inLanguage: lyricsLanguage(lyricsText), text: lyricsText }
    };
  }
  const video = videoSchema(track, trackVideo(track));
  if (video) recording.video = video;
  const links = track.links || {};
  const sameAs = [links.soundcloud, links.spotify, links.appleMusic, links.youtube, links.tidal, links.musicbrainz].filter((link) => /^https:\/\//.test(link || ""));
  if (sameAs.length) recording.sameAs = sameAs;
  return recording;
}

// The track's YouTube video, from its YouTube link (track.links.youtube, set
// per track in admin): the video ID, and the upload date and length the
// video's own schema needs (artist.json "videos", keyed by video ID). A
// track without a YouTube link has no video; one without an entry in
// "videos" gets the embed but no VideoObject, which Google requires a date for.
// The upload date must be a full time with a timezone (as YouTube gives it,
// e.g. 2026-11-25T05:40:56-08:00); Search Console flags a bare date.
function youtubeId(link) {
  try {
    const url = new URL(link);
    const id = url.hostname === "youtu.be" ? url.pathname.slice(1)
      : /(^|\.)youtube\.com$/.test(url.hostname)
        ? url.searchParams.get("v") || (url.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/) || [])[1]
        : null;
    return /^[A-Za-z0-9_-]{11}$/.test(id || "") ? id : null;
  } catch {
    return null;
  }
}

function minutesDuration(value) {
  const match = /^(\d+):([0-5]\d)$/.exec(value || "");
  return match ? `PT${Number(match[1])}M${Number(match[2])}S` : undefined;
}

function trackVideo(track) {
  const id = youtubeId(track.links?.youtube);
  if (!id) return null;
  const meta = (ARTIST.videos || {})[id] || {};
  return {
    id,
    watch: `https://www.youtube.com/watch?v=${id}`,
    embed: `https://www.youtube-nocookie.com/embed/${id}`,
    uploadDate: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/.test(meta.uploadDate || "") ? meta.uploadDate : null,
    duration: minutesDuration(meta.duration)
  };
}

function videoSchema(track, video) {
  if (!video?.uploadDate) return undefined;
  return {
    "@type": "VideoObject",
    name: `${ARTIST_NAME} - ${track.title}`,
    description: track.teaser || firstSentence(track.story) || track.title,
    thumbnailUrl: [`https://i.ytimg.com/vi/${video.id}/maxresdefault.jpg`, `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`],
    uploadDate: video.uploadDate,
    ...(video.duration ? { duration: video.duration } : {}),
    contentUrl: video.watch,
    embedUrl: video.embed
  };
}

function videoHtml(track, video) {
  if (!video) return "";
  return `<div class="video"><iframe src="${video.embed}" title="${escapeHtml(track.title)}" loading="lazy" allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div>
    <p class="watch"><a href="${video.watch}" rel="noopener">Watch on YouTube</a></p>`;
}

// The same song in another language (artist.json "languageVersions", e.g.
// { "sv": "mamma", "en": "mama-english-version" }): linked both ways and
// marked with hreflang, so search engines show each to its own audience.
const LANGUAGE_NAMES = { sv: "Swedish", en: "English" };
function languageVersions(slug) {
  const group = (ARTIST.languageVersions || []).find((versions) => Object.values(versions).includes(slug));
  return group ? Object.entries(group).filter(([lang, other]) => /^[a-z]{2}$/.test(lang) && other) : [];
}

function languageLinksHtml(slug) {
  const others = languageVersions(slug).filter(([, other]) => other !== slug);
  if (!others.length) return "";
  return `<p class="versions">${others.map(([lang, other]) =>
    `<a href="${escapeHtml(trackUrl(other))}" hreflang="${lang}">${lang === "en" ? "Also in English" : `${LANGUAGE_NAMES[lang] || lang} version`}</a>`).join(" · ")}</p>`;
}

// A few more tracks by title, beyond the previous and next ones, so visitors
// and crawlers can move on from any page (generate-site-files.js picks them).
function moreTracksHtml(more = []) {
  if (!more.length) return "";
  return `<h2>More tracks</h2>
    <ul class="more">${more.map((item) => `<li><a href="${escapeHtml(trackUrl(item.slug))}">${escapeHtml(item.title)}</a></li>`).join("")}</ul>`;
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
      + (art ? `<img src="${escapeHtml(art)}" alt="${escapeHtml(coverAlt(item.title))}" width="56" height="56" loading="lazy">` : `<span class="no-art"></span>`)
      + `<span><small>${label}</small><strong>${escapeHtml(item.title)}</strong></span></a>`;
  };
  return `<nav class="tracks" aria-label="More tracks">${link(previous, "prev", "← Previous track")}${link(next, "next", "Next track →")}</nav>`;
}

function openAppHtml(track) {
  const href = track.id ? `${SITE_BASE_PATH}?track=${encodeURIComponent(track.id)}` : SITE_BASE_PATH;
  return `<a class="open-app" href="${escapeHtml(href)}"><strong>Open in the app</strong><small>Every track, with stories and lyrics</small></a>`;
}

function renderSchemaScript(graph) {
  return `<script id="music-schema" type="application/ld+json">
${JSON.stringify({ "@context": "https://schema.org", "@graph": graph }, null, 2).replace(/</g, "\\u003c")}
  </script>`;
}

// The track's waveform as the seek bar, the same look as the app's player.
// Progressive enhancement: the page ships a plain <audio controls> (which is
// what crawlers and no-JS visitors get); this script, inlined so the page
// stays standalone, swaps in a play button and the waveform once it runs,
// and fetches the energy curve (a few kB) only after the page has loaded.
// The player box has a fixed height either way, so nothing shifts.
const WAVE_PLAYER_SCRIPT = `(() => {
  const box = document.querySelector(".player[data-energy]");
  if (!box || !window.fetch || !window.atob) return;
  const audio = box.querySelector("audio");
  const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.6v12.8a1 1 0 0 0 1.53.85l10-6.4a1 1 0 0 0 0-1.7l-10-6.4A1 1 0 0 0 8 5.6z"/></svg>';
  const PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.2"/><rect x="14" y="5" width="4" height="14" rx="1.2"/></svg>';
  const title = document.querySelector("h1").textContent;
  const total = Number(box.dataset.duration) || 0;
  const controls = document.createElement("div");
  controls.className = "wave-controls";
  controls.innerHTML = '<button type="button" class="play"></button><span class="wave"><canvas aria-hidden="true"></canvas><input type="range" min="0" step="0.1" value="0" aria-label="Seek"></span><span class="time"></span>';
  const button = controls.querySelector(".play");
  const canvas = controls.querySelector("canvas");
  const seek = controls.querySelector("input");
  const time = controls.querySelector(".time");
  let energy = null;
  const clock = (s) => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
  const length = () => (isFinite(audio.duration) && audio.duration) || total;
  function draw() {
    const progress = length() ? audio.currentTime / length() : 0;
    seek.max = String(length());
    seek.value = String(audio.currentTime);
    time.textContent = clock(audio.currentTime) + " / " + clock(length());
    if (!energy || !canvas.clientWidth) return;
    const ratio = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); }
    const c = canvas.getContext("2d");
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.clearRect(0, 0, w, h);
    const bars = Math.max(1, Math.floor((w + 2) / 5)), per = energy.length / bars, played = progress * bars;
    for (let bar = 0; bar < bars; bar++) {
      const start = Math.floor(bar * per), end = Math.max(start + 1, Math.min(energy.length, Math.ceil((bar + 1) * per)));
      let sum = 0;
      for (let i = start; i < end; i++) sum += energy[i];
      const bh = Math.max(2, (sum / (end - start) / 255) * h);
      c.fillStyle = bar < played ? "${ACCENT}" : "rgba(248, 245, 239, 0.35)";
      c.beginPath();
      if (c.roundRect) c.roundRect(bar * 5, (h - bh) / 2, 3, bh, 1); else c.rect(bar * 5, (h - bh) / 2, 3, bh);
      c.fill();
    }
  }
  function setPlaying(playing) {
    button.innerHTML = playing ? PAUSE : PLAY;
    button.setAttribute("aria-label", (playing ? "Pause " : "Play ") + title);
  }
  button.addEventListener("click", () => { if (audio.paused) audio.play().catch(() => {}); else audio.pause(); });
  seek.addEventListener("input", () => { audio.currentTime = Number(seek.value); draw(); });
  audio.addEventListener("play", () => setPlaying(true));
  audio.addEventListener("pause", () => setPlaying(false));
  for (const name of ["timeupdate", "loadedmetadata", "durationchange", "seeked"]) audio.addEventListener(name, draw);
  if ("ResizeObserver" in window) new ResizeObserver(draw).observe(canvas);
  setPlaying(false);
  audio.controls = false;
  box.classList.add("is-enhanced");
  box.prepend(controls);
  draw();
  const load = () => fetch(box.dataset.energy)
    .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
    .then((file) => { energy = Uint8Array.from(atob(file.data), (ch) => ch.charCodeAt(0)); box.classList.add("has-wave"); draw(); })
    .catch(() => {});
  if (document.readyState === "complete") load(); else window.addEventListener("load", load);
})();`;

// listeningScript is the source of src/listening-stats.js, passed in by the
// site build (this renderer never reads files). Without it, or without a
// track id, the page counts no listens.
function trackPage(track, { slug, lyricsText = track.lyricsText || "", previous = null, next = null, more = [], listeningScript = "", coverSize = null } = {}) {
  if (!slug) throw new Error("trackPage requires an explicit slug.");
  const url = trackUrl(slug);
  const title = `${track.title} – ${ARTIST_NAME}`;
  const description = track.teaser || firstSentence(track.story) || ARTIST_DESCRIPTION;
  const cover = absoluteUrl(track.cover || track.thumbnail);
  const image = cover || absoluteUrl(ARTIST.ogImage);
  const imageAlt = cover ? coverAlt(track.title) : ARTIST_NAME;
  const imageTags = [
    ["og:image", image],
    ...(cover && coverSize ? [["og:image:width", coverSize.width], ["og:image:height", coverSize.height]] : []),
    ["og:image:alt", imageAlt]
  ].map(([property, content]) => `<meta property="${property}" content="${escapeHtml(content)}">\n  `).join("");
  const t = escapeHtml(title);
  const d = escapeHtml(description);
  // The cover colour the media job derives (see pickCoverColor in
  // media-job/src/service.js), as the same soft glow the app's player panel
  // uses; tracks without one keep the plain dark background.
  const glow = /^#[0-9a-f]{6}$/.test(track.color || "") ? track.color : "#26222d";
  const schema = renderSchemaScript([artistSchema(), recordingSchema(track, slug, lyricsText, coverSize)]);
  const video = trackVideo(track);
  const alternates = languageVersions(slug)
    .map(([lang, other]) => `<link rel="alternate" hreflang="${lang}" href="${escapeHtml(trackUrl(other))}">`).join("\n  ");

  const energy = /^https:\/\/[^"\s<>]+\.json$/.test(track.energy || "") ? track.energy : "";
  const audioElement = `<audio controls preload="none" src="${escapeHtml(track.audio || "")}">Your browser cannot play audio. <a href="${escapeHtml(track.audio || "")}">Download the audio file</a>.</audio>`;
  const audioSection = !track.audio
    ? `<p class="processing">This track is still being processed. Please check back shortly.</p>`
    : energy
      ? `<div class="player" data-energy="${escapeHtml(energy)}" data-duration="${Number(track.duration) || 0}">${audioElement}</div>
    <script>${WAVE_PLAYER_SCRIPT}</script>`
      : `<div class="player">${audioElement}</div>`;
  const listening = listeningScript && track.audio && track.id
    ? `
    <script>(() => {
${listeningScript}
startListenSession(${JSON.stringify(String(track.id)).replace(/</g, "\\u003c")});
trackListening(document.querySelector(".player audio"));
})();</script>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${t}</title>
  <meta name="description" content="${d}">
  <link rel="canonical" href="${url}">
  ${alternates ? `${alternates}\n  ` : ""}  ${FAVICON}
  <meta property="og:site_name" content="${escapeHtml(ARTIST_NAME)}">
  <meta property="og:type" content="music.song">
  <meta property="og:title" content="${t}">
  <meta property="og:description" content="${d}">
  <meta property="og:url" content="${url}">
  ${image ? imageTags : ""}<meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${t}">
  <meta name="twitter:description" content="${d}">
  ${image ? `<meta name="twitter:image" content="${escapeHtml(image)}">\n  ` : ""}${schema}
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; min-height: 100vh; background: #050505 radial-gradient(130% 900px at 50% 0%, ${glow} 0%, ${glow} 20%, #050505 75%) no-repeat; color: #eee; font: 16px/1.5 system-ui, sans-serif; }
    main { max-width: 640px; margin: 0 auto; padding: 32px 20px 64px; }
    .cover { display: block; width: 100%; max-width: 320px; height: auto; margin: 0 auto 24px; border-radius: 12px; }
    h1 { font-size: 1.6rem; margin: 0 0 4px; }
    .byline { margin: 0 0 4px; color: #bbb; }
    .byline a { color: inherit; }
    .teaser { color: #bbb; margin: 0 0 24px; }
    .player { display: flex; align-items: center; height: 56px; margin: 0 0 24px; }
    .player audio { width: 100%; }
    .player.is-enhanced audio { display: none; }
    .wave-controls { display: flex; align-items: center; gap: 12px; width: 100%; }
    .wave-controls .play { flex: 0 0 48px; width: 48px; height: 48px; display: grid; place-items: center; padding: 0; border: 0; border-radius: 50%; background: ${ACCENT}; color: #1b1110; cursor: pointer; }
    .wave-controls .play svg { width: 22px; height: 22px; fill: currentColor; }
    .wave-controls .play:focus-visible, .wave input:focus-visible { outline: 2px solid ${ACCENT}; outline-offset: 2px; }
    .wave { position: relative; flex: 1; min-width: 0; height: 36px; }
    .wave canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
    .wave input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
    .player:not(.has-wave) .wave { background: linear-gradient(#ffffff40, #ffffff40) center / 100% 2px no-repeat; }
    .wave-controls .time { flex: none; color: #bbb; font-size: 0.85rem; font-variant-numeric: tabular-nums; }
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
    .track-card small { display: block; color: ${ACCENT}; font-size: 0.8rem; }
    .track-card strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    @media (max-width: 420px) { .tracks { grid-template-columns: 1fr; } .track-card[rel="next"] { flex-direction: row; text-align: left; } }
    .versions { margin: 0 0 16px; }
    .video { position: relative; aspect-ratio: 16 / 9; margin: 0 0 8px; border-radius: 12px; overflow: hidden; background: #000; }
    .video iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }
    .watch { margin: 0 0 24px; font-size: 0.9rem; }
    .more { margin: 0; padding-left: 1.2em; columns: 2; column-gap: 24px; }
    @media (max-width: 420px) { .more { columns: 1; } }
    .open-app { display: block; margin: 0 0 12px; padding: 14px 20px; border-radius: 16px; background: ${ACCENT}; color: #1b1110; text-align: center; text-decoration: none; }
    .open-app strong { display: block; font-size: 1.05rem; }
    .open-app small { display: block; font-size: 0.85rem; opacity: 0.8; }
    .open-app:hover { background: ${ACCENT_HOVER}; }
  </style>
</head>
<body>
  <main>
    ${image ? `<img class="cover" src="${escapeHtml(image)}" alt="${escapeHtml(imageAlt)}" width="480" height="480">` : ""}
    <h1>${escapeHtml(track.title)}</h1>
    <p class="byline">by <a href="${escapeHtml(SITE_HOME_URL)}">${escapeHtml(ARTIST_NAME)}</a></p>
    ${track.teaser ? `<p class="teaser">${escapeHtml(track.teaser)}</p>` : ""}
    ${languageLinksHtml(slug)}
    ${audioSection}${listening}
    ${videoHtml(track, video)}
    ${openAppHtml(track)}
    ${trackNavHtml(previous, next)}
    ${track.story ? `<h2>Story</h2>\n      ${paragraphsHtml(track.story)}` : ""}
    ${lyricsText ? `<h2>Lyrics</h2>\n      <div class="lyrics" lang="${lyricsLanguage(lyricsText)}">${paragraphsHtml(lyricsText)}</div>` : ""}
    ${track.credits ? `<p class="credits">${escapeHtml(track.credits)}</p>` : ""}
    ${moreTracksHtml(more)}
    ${listenLinksHtml(track.links)}
  </main>
</body>
</html>
`;
}

module.exports = { absoluteUrl, escapeHtml, paragraphsHtml, trackPage, lyricsLanguage, labelSchema, youtubeId };
