const fs = require("fs");
const path = require("path");

const rootDir = path.resolve(__dirname, "..");
const indexPath = path.join(rootDir, "index.html");
const playlistPath = path.join(rootDir, "public", "playlist.json");

const {
  ARTIST,
  PLAYLIST_PATH,
  SITE_URL,
  SITE_HOME_URL,
  SITE_BASE_PATH,
  ARTIST_NAME,
  ARTIST_PERSON,
  ARTIST_LOCATION,
  ARTIST_SUMMARY,
  ARTIST_BIO,
  ARTIST_SAME_AS,
  trackSlugs,
  trackUrl,
  isoDuration,
  lyricsFilePath
} = require("./site-content");
const { labelSchema, youtubeId } = require("./track-page");

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function cleanExternalUrl(value) {
  const url = String(value || "").trim();

  if (!url) {
    return "";
  }

  try {
    const parsedUrl = new URL(url);
    parsedUrl.search = "";
    parsedUrl.hash = "";

    return parsedUrl.toString();
  } catch {
    return url;
  }
}

function getLinks(track) {
  const links = track && typeof track.links === "object" ? track.links : {};

  return {
    soundcloud: typeof links.soundcloud === "string" ? cleanExternalUrl(links.soundcloud) : "",
    spotify: typeof links.spotify === "string" ? cleanExternalUrl(links.spotify) : "",
    appleMusic: typeof links.appleMusic === "string" ? cleanExternalUrl(links.appleMusic) : "",
    tidal: typeof links.tidal === "string" ? cleanExternalUrl(links.tidal) : "",
    // The video ID lives in the query (?v=), so YouTube links are rebuilt
    // from it instead of having their query stripped.
    youtube: typeof links.youtube === "string" && youtubeId(links.youtube) ? `https://www.youtube.com/watch?v=${youtubeId(links.youtube)}` : "",
    musicbrainz: typeof links.musicbrainz === "string" ? cleanExternalUrl(links.musicbrainz) : ""
  };
}

function getLyricsText(track) {
  const pointer = typeof track.lyrics === "string" ? track.lyrics.trim() : "";
  if (!pointer) return "";

  const file = lyricsFilePath(pointer);
  return file ? fs.readFileSync(path.join(rootDir, "public", file), "utf8").trim() : "";
}

/**
 * @typedef {Object} TrackLinks
 * @property {string} soundcloud
 * @property {string} spotify
 * @property {string} appleMusic
 * @property {string} tidal
 * @property {string} youtube
 */

/**
 * Presentation model for one track.
 * @typedef {Object} Track
 * @property {string} title
 * @property {string} id
 * @property {string} cover
 * @property {string} thumbnail
 * @property {string} teaser
 * @property {string} story
 * @property {string} lyrics
 * @property {string} lyricsText
 * @property {boolean} featured
 * @property {TrackLinks} links
 */

/** @returns {Track[]} */
function normalizeTracks(items) {
  if (!Array.isArray(items)) {
    throw new Error("playlist.json must contain an array.");
  }

  return items
    .map((item) => {
      const track = {
        title: typeof item.title === "string" ? item.title.trim() : "",
        id: String(item.id || "").trim(),
        // The address the track was published with; trackSlugs() checks it.
        slug: typeof item.slug === "string" ? item.slug : "",
        cover: typeof item.cover === "string" ? item.cover : "",
        thumbnail: typeof item.thumbnail === "string" ? item.thumbnail : "",
        teaser: typeof item.teaser === "string" ? item.teaser : "",
        story: typeof item.story === "string" ? item.story : "",
        lyrics: typeof item.lyrics === "string" ? item.lyrics : "",
        credits: typeof item.credits === "string" ? item.credits : "",
        audio: typeof item.audio === "string" ? item.audio : "",
        energy: typeof item.energy === "string" ? item.energy : "",
        duration: typeof item.duration === "number" ? item.duration : 0,
        release: item.release && typeof item.release === "object" ? item.release : null,
        featured: item.featured === true,
        color: typeof item.color === "string" && /^#[0-9a-f]{6}$/.test(item.color) ? item.color : "",
        links: getLinks(item)
      };
      track.lyricsText = getLyricsText(track);
      return track;
    })
    .filter((item) => item.title && item.id);
}

const SOCIAL_LINKS = ARTIST.socialLinks || [];

const APP_VERSION = require("../package.json").version;

// The app version, last in the track list. generate-site-files.js adds the
// commit it was built from.
function renderVersion() {
  return `<p class="app-version">Version ${escapeHtml(APP_VERSION)}</p>`;
}

function renderAbout() {
  const paragraphs = ARTIST_BIO.map((text) => `<p>${escapeHtml(text)}</p>`).join("\n        ");
  const signature = ARTIST_PERSON ? `<p class="about-signature">— ${escapeHtml(ARTIST_PERSON)}, ${escapeHtml(ARTIST_NAME)}</p>` : "";
  const linkClass = SOCIAL_LINKS.some(({ icon }) => !icon) ? "artist-links" : "social-links";
  return `<section class="about" id="about" aria-labelledby="about-title">
        <h2 id="about-title">About</h2>
        ${paragraphs}
        ${signature}
        <nav class="${linkClass}" aria-label="Artist social links">
          ${SOCIAL_LINKS.map(({ label, url, icon }) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(label)}">${icon ? `<img src="${escapeHtml(icon)}" alt="${escapeHtml(label)}">` : escapeHtml(label)}</a>`).join("\n          ")}
        </nav>
      </section>`;
}

function renderTrackList(tracks) {
  const slugs = trackSlugs(tracks);
  const featured = tracks.find((track) => track.featured) || tracks.find((track) => track.cover) || tracks[0];
  const title = ARTIST.taglineLines.length
    ? `<p>${escapeHtml(ARTIST_NAME.toUpperCase())}</p><h1>${ARTIST.taglineLines.map(escapeHtml).join("<br> ")}</h1>`
    : `<h1>${escapeHtml(ARTIST_NAME)}</h1>`;
  const intro = `<div class="intro">${title}</div>
    <h2 class="desktop-track-heading">Tracks</h2>`;
  if (!featured) {
    return `<div class="desktop-right">
      ${intro}
      ${renderAbout()}
      ${renderVersion()}
    </div>`;
  }

  const featuredArt = escapeHtml(featured.cover || "");
  const featuredTitle = escapeHtml(featured.title);
  const featuredTeaser = escapeHtml(featured.teaser);

  const feature = `<div class="mobile-feature">
      <div class="feature-art">
        <div class="feature-player-slot" id="teh-feature-player-slot" aria-label="Player"></div>
      </div>
      <div class="feature-copy">
        <h2 id="teh-feature-title">${featuredTitle}</h2><p id="teh-feature-teaser">${featuredTeaser}</p>
        <button class="feature-discover cursor-interaction" id="teh-feature-discover" data-discover="${escapeHtml(featured.id)}" type="button" aria-label="Discover the story of ${featuredTitle}"${(featured.story || featured.lyrics) ? "" : " hidden"}>Discover the story <svg class="icon icon-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      </div>
    </div>`;

  const rows = tracks.map((track) => {
    const title = escapeHtml(track.title);
    const teaser = escapeHtml(track.teaser);
    const story = escapeHtml(track.story).replace(/\n/g, "<br>");
    const lyrics = escapeHtml(track.lyricsText).replace(/\n/g, "<br>");
    const art = track.thumbnail || track.cover;
    const hasDiscover = Boolean(track.story || track.lyrics);

    const pageUrl = `${SITE_BASE_PATH}tracks/${slugs.get(track.id)}/`;
    const seoCopy = `<div class="track-seo-copy">
          <a href="${pageUrl}">${title}</a>
          ${story ? `<h3>${title} - Story</h3><p>${story}</p>` : ""}
          ${lyrics ? `<h3>${title} - Lyrics</h3><p>${lyrics}</p>` : ""}
        </div>`;

    return `<article class="row" aria-label="${title}">
        <div class="thumb">
          <div class="track-art">
            ${art
              ? `<img src="${escapeHtml(art)}" alt="" loading="lazy">`
              : `<div class="neutral-thumb" role="img" aria-label=""></div>`}
          </div>
          <button class="track cursor-interaction" data-play="${escapeHtml(track.id)}" type="button" aria-label="Play ${title}"><span aria-hidden="true"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.6v12.8a1 1 0 0 0 1.53.85l10-6.4a1 1 0 0 0 0-1.7l-10-6.4A1 1 0 0 0 8 5.6z"/></svg></span></button>
        </div>
        <div><strong class="track-name">${title}</strong>${teaser ? `<p>${teaser}</p>` : ""}</div>
        ${hasDiscover
          ? `<button class="quiet cursor-interaction" data-discover="${escapeHtml(track.id)}" type="button" aria-label="Discover the story of ${title}"><span class="desktop-wording">Discover <svg class="icon icon-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></span><span class="mobile-wording">Discover</span></button>`
          : ""}
        ${seoCopy}
      </article>`;
  }).join("\n");

  return `${feature}
    <div class="desktop-right">
      ${intro}
      ${rows}
      ${renderAbout()}
      ${renderVersion()}
    </div>`;
}

function absoluteUrl(path) {
  if (!path) return "";
  return /^https?:\/\//.test(path) ? path : `${SITE_URL}${path.startsWith("/") ? "" : "/"}${path}`;
}

/** MusicGroup node for the artist. */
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

/** MusicRecording node for one track; lyrics only where requested (track pages). */
function recordingSchema(track, slug, { withLyrics = false } = {}) {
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
        ...(track.links.musicbrainz ? { sameAs: track.links.musicbrainz } : {})
      }
    };
  }
  if (withLyrics && track.lyricsText) {
    recording.recordingOf = {
      "@type": "MusicComposition",
      name: track.title,
      lyrics: { "@type": "CreativeWork", text: track.lyricsText }
    };
  }
  const sameAs = [track.links.soundcloud, track.links.spotify, track.links.appleMusic, track.links.youtube, track.links.tidal, track.links.musicbrainz].filter(Boolean);
  if (sameAs.length) recording.sameAs = sameAs;
  return recording;
}

function renderSchemaScript(graph) {
  return `<script id="music-schema" type="application/ld+json">
${JSON.stringify({ "@context": "https://schema.org", "@graph": graph }, null, 2).replace(/</g, "\\u003c")}
  </script>`;
}

function renderMusicSchema(tracks) {
  const slugs = trackSlugs(tracks);
  const artist = { ...artistSchema(), track: tracks.map((track) => ({ "@id": `${trackUrl(slugs.get(track.id))}#recording` })) };
  return renderSchemaScript([artist, ...tracks.map((track) => recordingSchema(track, slugs.get(track.id)))]);
}

// The page title, the meta/Open Graph/Twitter tags, the home-screen tags
// and the artist's accent colour, from the resolved artist configuration. The
// media origin is marked (data-media-base) so the app reads it from here.
function renderArtistHead() {
  const title = escapeHtml(ARTIST.taglineLines.length ? `${ARTIST_NAME} – ${ARTIST.taglineLines.join(" ")}` : ARTIST_NAME);
  const name = escapeHtml(ARTIST_NAME);
  const description = escapeHtml(ARTIST.description);
  const image = escapeHtml(absoluteUrl(ARTIST.ogImage));
  const site = escapeHtml(SITE_HOME_URL);
  return [
    `<meta name="theme-color" content="${escapeHtml(ARTIST.themeColor)}" />`,
    `<meta name="mobile-web-app-capable" content="yes" />`,
    `<meta name="apple-mobile-web-app-capable" content="yes" />`,
    `<meta name="apple-mobile-web-app-title" content="${name}" />`,
    `<meta name="apple-mobile-web-app-status-bar-style" content="default" />`,
    `<meta name="description"\n    content="${description}" />`,
    `<title>${title}</title>`,
    `<link rel="canonical" href="${site}" />`,
    ``,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description"\n    content="${description}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:url" content="${site}" />`,
    ...(image ? [`<meta property="og:image" content="${image}" />`] : []),
    ``,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description"\n    content="${description}" />`,
    ...(image ? [`<meta name="twitter:image" content="${image}" />`] : []),
    `<link rel="icon" href="/images/favicon.ico" sizes="any" />`,
    `<link rel="icon" href="/images/favicon-16.png" sizes="16x16" type="image/png" />`,
    `<link rel="icon" href="/images/favicon-32.png" sizes="32x32" type="image/png" />`,
    `<link rel="icon" href="/images/icon-192.png" sizes="192x192" type="image/png" />`,
    `<link rel="icon" href="/images/icon-512.png" sizes="512x512" type="image/png" />`,
    `<link rel="apple-touch-icon" href="/images/icon-180.png" sizes="180x180" />`,
    `<link rel="manifest" href="/manifest.webmanifest" />`,
    `<link rel="preconnect" href="${escapeHtml(ARTIST.mediaBaseUrl)}" data-media-base${PLAYLIST_PATH === "playlist.json" ? "" : ` data-playlist-path="${escapeHtml(PLAYLIST_PATH)}"`} />`,
    `<style>#teh-design { --accent: ${escapeHtml(ARTIST.accentColor)}; }</style>`
  ].join("\n  ").replace(/\n {2}\n/g, "\n\n");
}

// The web app manifest, from the same configuration.
function renderManifest() {
  return JSON.stringify({
    name: ARTIST_NAME,
    short_name: ARTIST_NAME,
    start_url: SITE_BASE_PATH,
    display: "standalone",
    background_color: ARTIST.themeColor,
    theme_color: ARTIST.themeColor,
    icons: [
      { src: SITE_BASE_PATH + "images/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: SITE_BASE_PATH + "images/icon-512.png", sizes: "512x512", type: "image/png" }
    ]
  }, null, 2) + "\n";
}

function replaceGeneratedBlock(source, name, content) {
  const start = `<!-- ${name}_START -->`;
  const end = `<!-- ${name}_END -->`;
  const pattern = new RegExp(`${start}[\\s\\S]*?${end}`);

  if (!pattern.test(source)) {
    throw new Error(`Missing generated block markers: ${start} / ${end}`);
  }

  return source.replace(pattern, () => `${start}\n  ${content}\n  ${end}`);
}

function loadTracks() {
  return normalizeTracks(JSON.parse(fs.readFileSync(playlistPath, "utf8")));
}

module.exports = {
  escapeHtml,
  normalizeTracks,
  loadTracks,
  artistSchema,
  recordingSchema,
  renderSchemaScript,
  replaceGeneratedBlock,
  renderArtistHead,
  renderManifest
};

if (require.main === module) {
  const tracks = loadTracks();
  let indexHtml = fs.readFileSync(indexPath, "utf8");
  indexHtml = replaceGeneratedBlock(indexHtml, "ARTIST_HEAD", renderArtistHead());
  indexHtml = replaceGeneratedBlock(indexHtml, "MUSIC_SCHEMA", renderMusicSchema(tracks));
  fs.writeFileSync(path.join(rootDir, "public", "manifest.webmanifest"), renderManifest());
  indexHtml = replaceGeneratedBlock(indexHtml, "TRACK_LIST", renderTrackList(tracks));
  fs.writeFileSync(indexPath, indexHtml);
  console.log(`Generated SEO content for ${tracks.length} tracks.`);
}
