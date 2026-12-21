import { readFile } from "node:fs/promises";

export const SITE = "https://trakks.org/";

const escape = (value) => String(value).replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

/**
 * Reads an artist's published playlist and returns the tracks the homepage
 * mosaic needs. A missing playlist means the artist has no tracks yet; any
 * other failure stops the build, like a bad publication marker does.
 */
export async function fetchArtistTracks(artist, mediaOrigin, fetchImpl = fetch) {
  const url = new URL(`${artist.slug}/playlist.json`, mediaOrigin.replace(/\/*$/, "/"));
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(10000), redirect: "error" });
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`Could not read the playlist for ${artist.slug} (HTTP ${response.status})`);
  const playlist = await response.json();
  if (!Array.isArray(playlist)) throw new Error(`The playlist for ${artist.slug} is not a list`);
  return normalizeTracks(playlist, artist, mediaOrigin);
}

/** The accent artist pages fall back to (see scripts/site-content.js). */
export const DEFAULT_ACCENT = "#f8f5ef";

export function hexColour(value, fallback) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;
}

const RELEASE_FIELDS = ["type", "date", "label", "isrc"];
function releaseFacts(release) {
  if (!release || typeof release !== "object") return null;
  const facts = Object.fromEntries(RELEASE_FIELDS
    .filter((key) => typeof release[key] === "string" && release[key].trim())
    .map((key) => [key, release[key].trim().slice(0, 120)]));
  return Object.keys(facts).length ? facts : null;
}

const LINK_FIELDS = ["spotify", "appleMusic", "tidal", "soundcloud", "youtube", "musicbrainz"];
function listeningLinks(links) {
  if (!links || typeof links !== "object") return {};
  return Object.fromEntries(LINK_FIELDS.flatMap((key) => {
    try {
      const url = new URL(links[key]);
      return url.protocol === "https:" ? [[key, url.href]] : [];
    } catch {
      return [];
    }
  }));
}

// Playlists written before the move to media.trakks.org name this origin,
// which serves the same bucket.
const LEGACY_MEDIA_ORIGIN = "https://media.the-energy-hour.com";

/** Keeps only well-formed tracks whose media lives on the media origin. */
export function normalizeTracks(playlist, artist, mediaOrigin) {
  const origins = new Set([new URL(mediaOrigin).origin, LEGACY_MEDIA_ORIGIN]);
  const onMedia = (value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && origins.has(url.origin) ? url.href : null;
    } catch {
      return null;
    }
  };
  const lyricTimes = ({ lyrics, lyricTimes: times }) => onMedia(lyrics) && Array.isArray(times) && times.length > 0 && times.length <= 500 &&
    times.every((at, index) => Number.isFinite(at) && at >= 0 && (!index || at > times[index - 1]));
  const tracks = [];
  playlist.forEach((item, index) => {
    const id = typeof item?.id === "string" && /^[A-Za-z0-9-]{1,80}$/.test(item.id) ? item.id : null;
    const title = typeof item?.title === "string" ? item.title.trim().slice(0, 200) : "";
    const cover = onMedia(item?.cover);
    const audio = onMedia(item?.audio);
    if (!id || !title || !cover || !audio) {
      console.warn(`Skipping a track of ${artist.slug} without id, title, cover or audio (position ${index + 1}).`);
      return;
    }
    // The cover's WebP renderings (media-job), narrowest first.
    const coverSet = (Array.isArray(item.coverSet) ? item.coverSet : [])
      .map((entry) => ({ url: onMedia(entry?.url), width: entry?.width }))
      .filter(({ url, width }) => url && Number.isInteger(width) && width > 0 && width <= 4000)
      .sort((a, b) => a.width - b.width);
    // The track's own pictures for the song's scene: where a crop must look,
    // and each in a few sizes, smallest first.
    const percent = (value) => Number.isInteger(value) && value >= 0 && value <= 100;
    const size = (value) => Number.isInteger(value) && value > 0 && value <= 4000;
    const images = (Array.isArray(item.images) ? item.images : [])
      .filter((image) => percent(image?.x) && percent(image?.y) && Array.isArray(image.set))
      .map(({ x, y, set }) => ({ x, y, set: set
        .map((entry) => ({ url: onMedia(entry?.url), width: entry?.width, height: entry?.height }))
        .filter((entry) => entry.url && size(entry.width) && size(entry.height))
        .sort((a, b) => a.width - b.width) }))
      .filter(({ set }) => set.length).slice(0, 6);
    const date = typeof item.release?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.release.date)
      ? item.release.date : null;
    tracks.push({
      id,
      title,
      artist: artist.name,
      href: `${artist.site || artist.href}?track=${encodeURIComponent(id)}`,
      cover,
      ...(coverSet.length ? { coverSet } : {}),
      ...(images.length ? { images } : {}),
      audio,
      duration: typeof item.duration === "number" && item.duration > 0 ? Math.round(item.duration) : 0,
      teaser: typeof item.teaser === "string" ? item.teaser.trim().slice(0, 300) : "",
      // The back of the cover ("Upptäck historien"): story, lyrics file,
      // credits, release facts and listening links.
      story: typeof item.story === "string" ? item.story.trim().slice(0, 6000) : "",
      lyrics: onMedia(item.lyrics),
      // When each of its lines is sung, for the song's scene.
      ...(lyricTimes(item) ? { lyricTimes: item.lyricTimes } : {}),
      credits: typeof item.credits === "string" ? item.credits.trim().slice(0, 300) : "",
      release: releaseFacts(item.release),
      // The original of a remix, or another version of the same song, shown on
      // the back when the page has it too.
      ...(typeof item.remixOf === "string" && /^[A-Za-z0-9-]{1,80}$/.test(item.remixOf) ? { remixOf: item.remixOf } : {}),
      links: listeningLinks(item.links),
      artistSlug: artist.slug,
      // The track's own page (built with the artist's site) for search
      // engines and AI assistants; new tracks fall back to the artist page.
      page: typeof item.slug === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.slug)
        ? new URL(`tracks/${item.slug}/`, new URL(artist.site || artist.href, SITE)).href
        : new URL(`${artist.href}?track=${encodeURIComponent(id)}`, SITE).href,
      // The energy curve drawn as the player's waveform, the cover colour the
      // player glows in, and the artist's accent for the play buttons: the
      // same as on the artist's own page.
      energy: onMedia(item.energy),
      color: hexColour(item.color, null),
      accent: hexColour(artist.accent, DEFAULT_ACCENT),
      date,
      // Playlists list the newest track first. An undated newest track still
      // counts as new on the homepage.
      latest: index === 0 && !date
    });
  });
  return tracks;
}

// The shared layout (src/mosaic.js) and the homepage's own script, as one
// inline module: import lines go, and `export` keywords are dropped.
const mosaicScript = async () => {
  const read = async (path) => (await readFile(new URL(path, import.meta.url), "utf8"))
    .replace(/^import [^;]+;\n/gm, "")
    .replace(/^export /gm, "");
  const listening = (await read("../../src/listening-stats.js"))
    .replace("import.meta.env.VITE_STATS_URL", "['https://trakks.org', 'https://the-energy-hour.com'].includes(location.origin) ? 'https://stats.the-energy-hour.com' : ''");
  return `${await read("../../src/mosaic.js")}\n${listening}\n${await read("./trakks-scene.js")}\n${await read("./trakks-mosaic.js")}`;
};
// The skip buttons, in the player panel and in the song's scene.
const PREVIOUS_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="2.5" height="14" rx="1"/><path d="M19 5.8v12.4a1 1 0 0 1-1.5.86L9 13.86a1 1 0 0 1 0-1.72l8.5-5.2A1 1 0 0 1 19 5.8z"/></svg>`;
const NEXT_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="16.5" y="5" width="2.5" height="14" rx="1"/><path d="M5 5.8v12.4a1 1 0 0 0 1.5.86L15 13.86a1 1 0 0 0 0-1.72l-8.5-5.2A1 1 0 0 0 5 5.8z"/></svg>`;

const sceneStyles = () => readFile(new URL("./trakks-scene.css", import.meta.url), "utf8");

const absolute = (href) => new URL(href, SITE).href;
const isoDuration = (seconds) => seconds > 0 ? `PT${Math.floor(seconds / 60)}M${seconds % 60}S` : undefined;
const firstParagraph = (artist) => (artist.bio?.split(/\r?\n\s*\r?\n/, 1)[0] || artist.tagline || "").trim();
const joinNames = (names) => names.length > 1 ? `${names.slice(0, -1).join(", ")} och ${names.at(-1)}` : (names[0] || "");

/** The words search engines and link previews show for the homepage. */
export function homeDescription(artists) {
  const count = artists.reduce((sum, artist) => sum + (artist.tracks?.length || 0), 0);
  return `Upptäck ${joinNames(artists.map((artist) => artist.name))} på Trakks: ${count} spår att spela direkt, med berättelser och låttexter.`;
}

/**
 * Structured data: the site, the page and every artist. The tracks are
 * described on the artists' pages and their own: with all of them here too,
 * Google took the homepage for a copy of the-energy-hour.com.
 */
export function homeSchema(artists) {
  const artistId = (artist) => `${absolute(artist.href)}#artist`;
  const graph = [
    { "@type": "WebSite", "@id": `${SITE}#website`, url: SITE, name: "Trakks", inLanguage: "sv", description: homeDescription(artists) },
    {
      "@type": "CollectionPage", "@id": `${SITE}#webpage`, url: SITE, name: "Trakks", inLanguage: "sv",
      isPartOf: { "@id": `${SITE}#website` },
      primaryImageOfPage: { "@type": "ImageObject", url: `${SITE}og-image.jpg`, width: 1200, height: 630 },
      about: artists.map((artist) => ({ "@id": artistId(artist) })),
      mainEntity: {
        "@type": "ItemList", name: "Artister på Trakks", numberOfItems: artists.length,
        itemListElement: artists.map((artist, index) => ({ "@type": "ListItem", position: index + 1, item: { "@id": artistId(artist) } }))
      }
    },
    ...artists.map((artist) => ({ ...musicGroup(artist, artistId(artist), absolute(artist.href)), track: undefined }))
  ];
  return { "@context": "https://schema.org", "@graph": graph };
}

/** The files published next to the homepage at the root of trakks.org. */
export function renderSiteFiles(artists, today = new Date().toISOString().slice(0, 10)) {
  // Every artist has a page on trakks.org (rendered with the homepage). Their
  // own sites, with track pages, sitemap and llms.txt, are listed where they
  // are published on trakks.org.
  const siteOf = (artist) => absolute(artist.site || artist.href);
  const sitesOnTrakks = artists.filter((artist) => siteOf(artist).startsWith(SITE) && siteOf(artist) !== SITE);
  const manifest = {
    name: "Trakks", short_name: "Trakks", description: homeDescription(artists), lang: "sv",
    id: "/", start_url: "/", scope: "/", display: "standalone",
    background_color: "#000000", theme_color: "#000000",
    icons: [
      { src: "/trakks-shards-icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/trakks-shards-icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/trakks-shards-icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
    ]
  };
  const robots = ["User-agent: *", "Allow: /", "", `Sitemap: ${SITE}sitemap.xml`,
    ...sitesOnTrakks.map((artist) => `Sitemap: ${siteOf(artist)}sitemap.xml`), ""].join("\n");
  const urls = [SITE, ...artists.map((artist) => absolute(artist.href)).filter((url) => url.startsWith(SITE) && url !== SITE)];
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((url) => `  <url><loc>${escape(url)}</loc><lastmod>${today}</lastmod></url>`).join("\n")}
</urlset>
`;
  const md = (value) => String(value).replace(/[\[\]]/g, "");
  const llms = [
    "# Trakks",
    "",
    `> ${homeDescription(artists)}`,
    "",
    "Trakks (https://trakks.org/) samlar oberoende artister. Varje spår kan spelas direkt i webbläsaren och har ofta en berättelse, låttext och fakta om utgåvan. Varje artist har en egen sida med alla sina spår.",
    "",
    "## Artister",
    "",
    ...artists.map((artist) => `- [${md(artist.name)}](${absolute(artist.href)}) (${artist.tracks?.length || 0} spår): ${md(firstParagraph(artist) || "Artist på Trakks")}. Mer: ${siteOf(artist)}llms.txt`.replace(/([.!?])\. Mer:/, "$1 Mer:")),
    "",
    "## Spår",
    ...artists.flatMap((artist) => ["", `### ${md(artist.name)}`, "",
      ...(artist.tracks || []).map((track) => `- [${md(track.title)}](${track.page})${track.teaser ? `: ${md(track.teaser)}` : ""}${track.date ? ` (${track.date})` : ""}`)]),
    ""
  ].join("\n");
  return {
    "manifest.webmanifest": nfc(JSON.stringify(manifest, null, 2) + "\n"),
    "robots.txt": robots,
    "sitemap.xml": nfc(sitemap),
    "llms.txt": nfc(llms)
  };
}

/** Static files copied next to the homepage (see admin/trakks-home). */
// The icons have names of their own: phones keep a home screen icon by its
// address, so a new icon needs a new one. The generic names carry the same
// image for devices that ask for /apple-touch-icon.png directly, and so do
// the names of earlier icons, for apps installed with them.
export const HOME_ICONS = ["trakks-shards-favicon-32.png", "trakks-shards-apple-touch-icon.png", "trakks-shards-icon-192.png",
  "trakks-shards-icon-512.png", "trakks-shards-icon-maskable-512.png",
  "trakks-favicon-32.png", "trakks-apple-touch-icon.png", "trakks-icon-192.png", "trakks-icon-512.png",
  "trakks-icon-maskable-512.png", "apple-touch-icon.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png",
  "favicon-snitt-t-32.png", "apple-touch-icon-snitt-t.png", "icon-snitt-t-192.png", "icon-snitt-t-512.png", "icon-snitt-t-maskable-512.png"];
export const HOME_ASSETS = [...HOME_ICONS, "og-image.jpg"];

/** Self-hosted fonts (src/fonts), copied next to the homepage. */
export const HOME_FONTS = ["bricolage-grotesque-latin.woff2", "bricolage-grotesque-latin-ext.woff2", "inter-latin.woff2", "inter-latin-ext.woff2"];
const LATIN = "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";
const LATIN_EXT = "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF";
const fontFaces = [
  ["Bricolage Grotesque", "600 800", "bricolage-grotesque-latin.woff2", LATIN],
  ["Bricolage Grotesque", "600 800", "bricolage-grotesque-latin-ext.woff2", LATIN_EXT],
  ["Inter", "400 800", "inter-latin.woff2", LATIN],
  ["Inter", "400 800", "inter-latin-ext.woff2", LATIN_EXT]
].map(([family, weight, file, range]) =>
  `@font-face { font-family: "${family}"; font-style: normal; font-weight: ${weight}; font-display: swap; src: url("/${file}") format("woff2"); unicode-range: ${range}; }`).join("\n    ");

// Unicode NFC: an å typed on a Mac can arrive as "a" plus a combining ring.
// The fonts' Latin subset does not cover the ring, so the browser fetched the
// extended subsets as well and drew the ring in a fallback font. Composed, it
// is one ordinary letter. Slugs are unaffected (slugify() decomposes first).
const nfc = (text) => text.normalize("NFC");

/** JSON for a <script type="application/json"> block. */
const scriptJson = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

/** What search engines and link previews show for an artist's page. */
export function artistDescription(artist) {
  const tracks = `${artist.tracks?.length || 0} spår med berättelser och låttexter`;
  const about = summaryOf(artist);
  if (!about) return `Lyssna på ${artist.name} på Trakks: ${tracks}.`;
  // The artist's own words lead, since they are what a search snippet shows.
  const short = about.length > 160 ? `${about.slice(0, 157).replace(/\s+\S*$/, "")}…` : about;
  return `${short} ${tracks} på Trakks.`;
}

/** How search engines describe the artist: the summary, else the bio's start. */
const summaryOf = (artist) => (artist.summary || "").trim() || firstParagraph(artist);

/** The title of an artist's page. */
export const artistTitle = (artist) => `${artist.name} – musik, berättelser och låttexter | Trakks`;

/** Who the artist is, for structured data: text, genres, people, links. */
function musicGroup(artist, id, url) {
  const links = (artist.links || []).filter((link) => /^https:\/\//.test(link));
  return {
    "@type": "MusicGroup", "@id": id, name: artist.name, url,
    description: summaryOf(artist) || undefined,
    image: artist.tracks?.[0]?.cover || undefined,
    genre: artist.genres?.length ? artist.genres : undefined,
    foundingLocation: artist.location ? { "@type": "Place", name: artist.location } : undefined,
    member: artist.person ? { "@type": "Person", name: artist.person } : undefined,
    sameAs: links.length ? links : undefined,
    track: (artist.tracks || []).map((track) => ({ "@id": `${track.page}#recording` }))
  };
}

/** The artist's own label (artist.json "label") as an organisation on its site. */
function labelNode(artist, url) {
  const label = artist.label;
  if (!label?.name) return null;
  const sameAs = (label.sameAs || []).filter((link) => /^https:\/\//.test(link));
  return { "@type": "Organization", "@id": `${url}#label`, name: label.name, url, ...(sameAs.length ? { sameAs } : {}) };
}

/**
 * Structured data for an artist's page on the artist's own domain: the site
 * is the artist's, and the label is an organisation of its own that the
 * artist and the releases point to (the track pages use the same @ids).
 */
export function domainSchema(artist) {
  const url = artist.site;
  const id = `${url}#artist`;
  const label = labelNode(artist, url);
  const group = musicGroup(artist, id, url);
  if (label) group.recordLabel = { "@id": label["@id"] };
  return {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebSite", "@id": `${url}#website`, url, name: artist.name, inLanguage: "en", publisher: label ? { "@id": label["@id"] } : undefined },
      {
        "@type": "ProfilePage", "@id": `${url}#webpage`, url, name: artist.name, inLanguage: "en",
        isPartOf: { "@id": `${url}#website` }, mainEntity: { "@id": id }
      },
      group,
      ...(label ? [label] : []),
      ...(artist.tracks || []).map((track) => ({
        "@type": "MusicRecording", "@id": `${track.page}#recording`, name: track.title, url: track.page,
        byArtist: { "@id": id }, image: track.cover, duration: isoDuration(track.duration),
        datePublished: track.date || undefined, description: track.teaser || undefined
      }))
    ]
  };
}

// The artist's places elsewhere, as set in the admin (or artist.json "sameAs"),
// for the list at the end of their page: one link per service, anything else
// by its site's name. Databases are for machines and stay in the structured
// data.
const SERVICES = [["Spotify", "open.spotify.com"], ["YouTube", "www.youtube.com", "youtube.com"], ["YouTube Music", "music.youtube.com"],
  ["SoundCloud", "soundcloud.com"], ["Apple Music", "music.apple.com"], ["TIDAL", "tidal.com", "listen.tidal.com"],
  ["Instagram", "www.instagram.com", "instagram.com"], ["Facebook", "www.facebook.com", "facebook.com"]];
const DATABASES = ["musicbrainz.org", "www.wikidata.org", "isni.org", "www.discogs.com"];
export function artistLinks(links) {
  const places = new Map();
  for (const url of links || []) {
    if (!/^https:\/\//.test(url) || !URL.canParse(url)) continue;
    const { hostname } = new URL(url);
    if (DATABASES.includes(hostname)) continue;
    const label = SERVICES.find(([, ...hosts]) => hosts.includes(hostname))?.[0] || hostname.replace(/^www\./, "");
    if (!places.has(label)) places.set(label, url);
  }
  return [...places].map(([label, url]) => ({ label, url }));
}

/** What search engines show for an artist's page on its own domain. */
export function domainDescription(artist) {
  const about = summaryOf(artist);
  const n = artist.tracks?.length || 0;
  const tracks = `Listen to ${n} ${n === 1 ? "track" : "tracks"} with stories and lyrics.`;
  return about ? `${about} ${tracks}` : `${artist.name}. ${tracks}`;
}

/** Structured data for an artist's page: the page, the artist and its tracks. */
export function artistSchema(artist) {
  const url = absolute(artist.href);
  const id = `${url}#artist`;
  return {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebSite", "@id": `${SITE}#website`, url: SITE, name: "Trakks", inLanguage: "sv" },
      {
        "@type": "ProfilePage", "@id": `${url}#webpage`, url, name: artistTitle(artist), inLanguage: "sv",
        isPartOf: { "@id": `${SITE}#website` }, mainEntity: { "@id": id },
        breadcrumb: { "@type": "BreadcrumbList", itemListElement: [
          { "@type": "ListItem", position: 1, name: "Trakks", item: SITE },
          { "@type": "ListItem", position: 2, name: artist.name, item: url }
        ] }
      },
      musicGroup(artist, id, url),
      ...(artist.tracks || []).map((track) => ({
        "@type": "MusicRecording", "@id": `${track.page}#recording`, name: track.title, url: track.page,
        byArtist: { "@id": id }, image: track.cover, duration: isoDuration(track.duration),
        datePublished: track.date || undefined, description: track.teaser || undefined
      }))
    ]
  };
}

// How many of each artist's tracks the homepage's index lists (the same
// number as in trakks-mosaic.js).
const HOME_TRACKS = 5;
const HOME_TITLE = "Trakks – upptäck artisterna och spela deras musik";
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const latestDate = (artist) => (artist.tracks || []).reduce((latest, track) => (track.date || "") > latest ? track.date : latest, "");
// The same drawing as in index.html.
const WORDMARK = '<svg role="img" aria-label="Trakks" viewBox="0 0 598 190"><g transform="translate(-90 -98)"><path fill="#080808" d="M93 273L110 161Q112 144 129 143L670 101Q687 100 684 117L666 234Q664 248 650 249L106 284Q91 285 93 273Z"/><g fill="#FF9D16" fill-rule="evenodd"><path d="M126 211L135 181L161 179L173 155Q174 153 177 153L206 151L198 176L232 174L223 204L189 207L184 225Q180 241 216 225L210 251C170 275 137 261 149 224L154 209Z"/><path d="M218 255L245 174L275 172L270 188Q285 168 305 169L292 201Q262 199 255 231L248 253Z"/><path d="M307 177C353 156 402 159 388 201L373 246L342 248L345 239C319 263 273 252 288 221Q296 199 358 195Q363 176 299 202ZM352 210Q314 210 318 225Q334 235 352 210Z"/><path d="M376 246L411 139Q412 136 415 136L444 134L425 192L459 159L494 157L451 201L469 241L435 243L416 211L406 244Z"/><path d="M472 240L507 133Q508 130 511 130L540 128L521 186L555 153L590 151L547 195L565 235L531 237L512 205L502 238Z"/><path d="M565 226L582 206Q596 218 616 213Q625 207 603 203C546 191 607 128 656 157L639 177Q625 169 612 173Q604 179 628 183C682 197 615 257 565 226Z"/></g></g></svg>';

/** Trakks' own icons; an artist's domain passes its own (see scripts/generate-site-files.js). */
export const TRAKKS_ICONS = { icon32: "/trakks-shards-favicon-32.png", icon192: "/trakks-shards-icon-192.png", apple: "/trakks-shards-apple-touch-icon.png" };

// The words the page itself writes: Swedish on trakks.org, English on an
// artist's own domain. (The script's texts, such as the story sheet, stay
// Swedish for now.)
const SV = {
  lang: "sv", locale: "sv_SE", latest: "senast", eyebrow: "Artist på Trakks", cover: "Omslag",
  tracks: (n) => count(n, "spår", "spår"), artists: (n) => count(n, "artist", "artister"), everyone: (n) => `Alla ${count(n, "artist", "artister")}`,
  homeLabel: "Trakks, alla artister", showArtists: "Visa artister", closeArtists: "Stäng artister", artistsLabel: "Artister",
  newestFirst: "Senast släppt först", allArtists: "Alla artister", tracksLabel: "Spår",
  catalogArtist: "Spår med länkar till låtarnas egna sidor", catalogAll: "Senaste spåren, med länkar till låtarnas egna sidor",
  artistLinks: "Artistens länkar", moreArtists: "Fler artister på Trakks", moreOnTrakks: "Fler artister på Trakks",
  noArtists: "Här visas artisterna när deras musik är publicerad.", story: "Berättelse", seek: "Position i spåret",
  playback: "Uppspelning", previous: "Föregående spår", play: "Spela", next: "Nästa spår", discover: "Upptäck historien",
  scene: "Låtens scen", stepInside: "Följ med in", cancel: "Avbryt"
};
const EN = {
  lang: "en", locale: "en_US", latest: "latest", eyebrow: "Artist on Trakks", cover: "Cover",
  tracks: (n) => count(n, "track", "tracks"), artists: (n) => count(n, "artist", "artists"), everyone: (n) => `All ${count(n, "artist", "artists")}`,
  homeLabel: "Trakks, all artists", showArtists: "Show artists", closeArtists: "Close artists", artistsLabel: "Artists",
  newestFirst: "Newest release first", allArtists: "All artists on Trakks", tracksLabel: "Tracks",
  catalogArtist: "Tracks, with links to each track's own page", catalogAll: "Latest tracks, with links to each track's own page",
  artistLinks: "The artist's links", moreArtists: "More artists from the label on Trakks", moreOnTrakks: "More artists from the label on Trakks",
  noArtists: "Artists appear here once their music is published.", story: "Story", seek: "Position in the track",
  playback: "Playback", previous: "Previous track", play: "Play", next: "Next track", discover: "Discover the story",
  scene: "The song's scene", stepInside: "Step inside", cancel: "Cancel"
};

/**
 * The homepage, or with `slug` the page of one artist. Both are the same
 * page: every artist's tracks are embedded, and the script switches between
 * them in place (see trakks-mosaic.js), so the music keeps playing.
 */
export async function renderDirectoryPage(artists, slug = null, { domain = false, icons = TRAKKS_ICONS, moved = [] } = {}) {
  const current = slug ? artists.find((artist) => artist.slug === slug) : null;
  if (slug && !current) throw new Error("Unknown artist: " + slug);
  // On the artist's own domain (e.g. the-energy-hour.com) the page is the
  // artist's: its own canonical, title and language. Links to Trakks itself
  // (the homepage, all artists) then go to trakks.org.
  if (domain && !/^https:\/\//.test(current?.site || "")) throw new Error("A domain page needs an artist with an https site");
  const t = domain ? EN : SV;
  const trakksHome = domain ? SITE : "/";
  // The artist drawer and lists start with whoever released last.
  const sorted = [...artists].sort((a, b) => latestDate(b).localeCompare(latestDate(a)));
  const tracks = sorted.flatMap((artist) => artist.tracks || []);
  // The latest release (the newest release date, else the newest track of
  // whoever released last) comes first in the page's data, and the homepage
  // opens on it. So the build knows the first cover and can preload it.
  const latest = tracks.reduce((best, track) => (track.date || "") > (best.date || "") ? track : best, tracks[0]);
  const ordered = latest ? [latest, ...tracks.filter((track) => track !== latest)] : tracks;
  const first = (current ? ordered.filter((track) => current.tracks?.includes(track)) : ordered)[0];
  const firstCover = first?.cover;
  // With WebP renderings the preload offers the same choice as the open
  // cover's srcset; the open cover is two units of the mosaic wide (see
  // unitsFor in src/mosaic.js), the full width on a phone.
  const firstSrcset = first?.coverSet?.length
    ? ` imagesrcset="${escape(first.coverSet.map(({ url, width }) => `${url} ${width}w`).join(", "))}" imagesizes="(max-width: 599px) 100vw, (max-width: 999px) 50vw, (max-width: 1599px) 34vw, 25vw"`
    : "";
  // The artist card on the back of a cover, and the links on their page.
  const artistCards = sorted.map(({ slug, name, href, tracks: own = [], ...artist }) => ({
    slug, name, href, count: own.length,
    about: firstParagraph({ ...artist }).slice(0, 600), links: artistLinks(artist.links)
  }));
  // On an artist's own domain the page only knows that artist, so the counts
  // of all Trakks artists give way to a plain pointer to Trakks.
  const totals = domain ? "trakks.org" : `${t.tracks(tracks.length)} · ${t.artists(artists.length)}`;
  const everyone = domain ? t.allArtists : t.everyone(artists.length);
  const url = domain ? current.site : current ? absolute(current.href) : SITE;
  const description = domain ? domainDescription(current) : current ? artistDescription(current) : homeDescription(artists);
  const title = domain ? current.name : current ? artistTitle(current) : HOME_TITLE;
  // A wide share image (1200×630): Trakks' own, or on an artist's domain the
  // artist's (artist.json "ogImage"); an artist's page on Trakks shows its
  // latest cover.
  const shareImage = domain ? current.ogImage || null : current ? null : `${SITE}og-image.jpg`;
  const image = shareImage || current?.tracks?.[0]?.cover || `${SITE}og-image.jpg`;
  const schema = domain ? domainSchema(current) : current ? artistSchema(current) : homeSchema(sorted);
  const hidden = (show) => (show ? "" : " hidden");
  // The drawer's covers are about 40 px: the smallest WebP rendering will do.
  const cover = (track) => `<img src="${escape(track.coverSet?.[0]?.url || track.cover)}" alt="" loading="lazy" decoding="async">`;

  // The drawer behind the Trakks bar: every artist with a few covers, the
  // number of tracks, the latest one and the start of their text.
  const drawerRows = sorted.map((artist) => {
    const own = artist.tracks || [];
    const about = firstParagraph(artist);
    return `<li><a class="drawer-row" href="${escape(artist.href)}" data-artist="${escape(artist.slug)}"${artist === current ? ' aria-current="page"' : ""}>` +
      `<span class="stack">${own.slice(0, 3).map(cover).join("")}</span>` +
      `<span class="drawer-text"><b>${escape(artist.name)}</b><span class="drawer-sub">${escape(t.tracks(own.length))}${own[0] ? ` · ${t.latest} ${escape(own[0].title)}` : ""}</span>` +
      `${about ? `<span class="drawer-about">${escape(about)}</span>` : ""}</span><span class="drawer-go" aria-hidden="true"></span></a></li>`;
  }).join("\n      ");
  // The head of an artist's page. Only the page's own artist is in the HTML,
  // so each artist's page is about that artist; the script builds the others
  // from the embedded data when the reader switches.
  const heads = (current ? [current] : []).map((artist) => {
    const own = artist.tracks || [];
    const about = firstParagraph(artist);
    return `<section class="artist-head" data-artist="${escape(artist.slug)}" style="--cover-color:${own[0]?.color || "#26222d"}">
      <p class="artist-eyebrow">${t.eyebrow}</p>
      <h1 class="artist-name">${escape(artist.name)}</h1>
      ${about ? `<p class="artist-about">${escape(about)}</p>` : ""}
      <p class="artist-stats">${escape(t.tracks(own.length))}${own[0] ? ` · ${t.latest} ${escape(own[0].title)}` : ""}</p>${domain ? `
      <p class="artist-more"><a href="${SITE}">${t.moreOnTrakks}</a></p>` : ""}
    </section>`;
  }).join("\n    ");
  // The list of other artists has room for a short line only. A biography
  // belongs on the artist's own page: here it would read as the page's own.
  const artistItems = sorted.map((artist) => {
    const about = artist.tagline || t.tracks(artist.tracks?.length || 0);
    return `<li data-artist="${escape(artist.slug)}"${hidden(artist !== current)}><a href="${escape(artist.href)}"><span class="name">${escape(artist.name)}</span>` +
      `${about ? `<span class="about">${escape(about)}</span>` : ""}</a></li>`;
  }).join("\n        ");
  // Above the other artists; the script fills it in for the artist chosen.
  const currentLinks = artistLinks(current?.links);
  // A plain index of the tracks, linking to their own pages: readable without
  // JavaScript and by search engines and AI assistants. An artist's page lists
  // all their tracks. The homepage lists the latest few of each artist and
  // leaves out the teasers, so that it is a page of its own and not a copy of
  // the artists' pages; the script adds the rest when an artist is chosen.
  const hasTracks = tracks.length > 0;
  // What Trakks is, in words found on no other page.
  const aboutTrakks = current || !hasTracks ? "" : `<section class="about-trakks" aria-labelledby="about-heading">
      <h2 id="about-heading">Om Trakks</h2>
      <p>Trakks är ett litet skivbolags hem på webben. The Energy Hour väljer ut musiken, och här hittar du låtar av ${escape(joinNames(sorted.filter((artist) => artist.tracks?.length).map((artist) => artist.name)))}.</p>
      <p>Du lyssnar direkt på sidan, utan app, konto eller prenumeration. Många låtar har en berättelse om hur de kom till, och en text att läsa medan musiken spelar.</p>
    </section>
    `;
  const catalog = sorted.filter((artist) => artist.tracks?.length && (!current || artist === current)).map((artist) => `<section class="catalog-artist" data-artist="${escape(artist.slug)}">
        <h3><a href="${escape(artist.href)}">${escape(artist.name)}</a></h3>
        <ol>
          ${(current ? artist.tracks : artist.tracks.slice(0, HOME_TRACKS)).map((track, index) => `<li${index < HOME_TRACKS ? "" : ' class="catalog-rest"'}><a href="${escape(track.page)}">${escape(track.title)}</a>${current && track.teaser ? ` <span>${escape(track.teaser)}</span>` : ""}</li>`).join("\n          ")}
        </ol>${!current && artist.tracks.length > HOME_TRACKS ? `
        <p class="catalog-more"><a href="${escape(artist.href)}">Alla ${artist.tracks.length} spår av ${escape(artist.name)}</a></p>` : ""}
      </section>`).join("\n      ");

  return nfc(`<!doctype html>
<html lang="${t.lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="description" content="${escape(description)}">
  <meta name="theme-color" content="#000000">
  <link rel="canonical" href="${escape(url)}">
  <title>${escape(title)}</title>
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="icon" href="${icons.icon32}" sizes="32x32" type="image/png">
  <link rel="icon" href="${icons.icon192}" sizes="192x192" type="image/png">
  <link rel="preload" href="/bricolage-grotesque-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="/inter-latin.woff2" as="font" type="font/woff2" crossorigin>
${firstCover ? `  <link rel="preload" href="${escape(firstCover)}"${firstSrcset} as="image" fetchpriority="high">
  <link rel="preconnect" href="${escape(new URL(firstCover).origin)}" crossorigin>
` : ""}  <link rel="apple-touch-icon" href="${icons.apple}" sizes="180x180">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="${escape(domain ? current.name : "Trakks")}">
  <meta name="apple-mobile-web-app-status-bar-style" content="black">
  <meta property="og:type" content="${current ? "profile" : "website"}">
  <meta property="og:site_name" content="${escape(domain ? current.name : "Trakks")}">
  <meta property="og:locale" content="${t.locale}">
  <meta property="og:url" content="${escape(url)}">
  <meta property="og:title" content="${escape(title)}">
  <meta property="og:description" content="${escape(description)}">
  <meta property="og:image" content="${escape(image)}">
  ${!shareImage ? "" : `<meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  `}<meta property="og:image:alt" content="${escape(domain && shareImage ? current.name : current ? `${t.cover}: ${current.tracks?.[0]?.title || current.name}` : "Trakks: omslag från artisternas spår")}">
  <meta name="twitter:card" content="${shareImage ? "summary_large_image" : "summary"}">
  <meta name="twitter:title" content="${escape(title)}">
  <meta name="twitter:description" content="${escape(description)}">
  <meta name="twitter:image" content="${escape(image)}">
  <link rel="alternate" type="text/plain" href="/llms.txt" title="${escape(domain ? `${current.name} for AI assistants` : "Trakks för AI-assistenter")}">
  <script type="application/ld+json">${scriptJson(schema)}</script>
  <style>
    :root { color-scheme: dark; --ink: #f8f5ef; --muted: #c1bbc4; --panel: #26222d; --panel-edge: #4a4453; --rule: #39343e;
      --display: "Bricolage Grotesque", "Inter", system-ui, sans-serif;
      font-family: "Inter", system-ui, -apple-system, "Segoe UI", sans-serif; background: #000; color: var(--ink); }
    ${fontFaces}
    /* The wordmark: "trakks" in amber on a slanted black plate. */
    .wordmark { display: block; margin: 0; line-height: 0; }
    .wordmark svg { display: block; width: auto; height: 40px; }
    /* No scroll anchoring: when a tile unfolds the others move, and the
       browser would otherwise shift the page to follow one of them. */
    html { overflow-anchor: none; }
    body { margin: 0; }
    a { color: inherit; }
    :focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
    /* The Trakks bar. It is the bottom edge of the artist drawer, which hides
       above the screen: a tap on the bar or a pull down opens it, which the
       grip line under the bar hints at. */
    :root { --bar-bg: rgb(0 0 0 / 72%); --bar-radius: 0 0 20px 20px; }
    .bar { position: sticky; top: 0; z-index: 4; display: flex; align-items: center; gap: 1rem;
      min-height: 54px; padding: env(safe-area-inset-top) calc(88px + env(safe-area-inset-right)) 6px max(16px, env(safe-area-inset-left));
      border-bottom: 1px solid rgb(255 255 255 / 14%); border-radius: var(--bar-radius); cursor: pointer; touch-action: none; user-select: none;
      background: var(--bar-bg); -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px); }
    /* The wordmark leads home, as logos do: the homepage goes back to its
       start, an artist's page to all artists. A pull from it still opens
       the drawer. */
    .bar-home { color: inherit; text-decoration: none; }
    /* The bar names the artist shown, or all of them on the homepage, next to
       the wordmark: the right end belongs to the assistant (trakks-scene.js). */
    .bar-artist, .bar-count { min-width: 0; margin: 0; color: #ffa733; font: 750 1rem/1.2 var(--display); letter-spacing: -.01em;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .bar-artist[hidden], .bar-count[hidden] { display: none; }
    .bar-grip, .drawer-grip { position: absolute; left: 50%; bottom: 0; width: 88px; height: 18px; padding: 0; border: 0; background: none; cursor: pointer; transform: translateX(-50%); }
    .bar-grip::before, .drawer-grip::before { content: ""; position: absolute; left: 24px; bottom: 6px; width: 40px; height: 4px; border-radius: 2px; background: rgb(255 255 255 / 40%); }
    /* The artist drawer. Its foot is a copy of the bar: while the drawer is
       out, the foot takes the bar's place and moves down with the finger, the
       list coming into view above it. Closed, it waits with the foot exactly
       over the bar. Its surface turns from the bar's see-through black to
       solid as it opens (--shade). */
    .drawer-scrim { position: fixed; inset: 0; z-index: 7; background: rgb(0 0 0 / 55%); }
    .drawer { position: fixed; z-index: 8; top: 0; left: 0; right: 0; max-width: 640px; max-height: 84dvh; margin: 0 auto; box-sizing: border-box;
      display: flex; flex-direction: column; padding-top: env(safe-area-inset-top); background: var(--bar-bg);
      -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px);
      border-bottom: 1px solid rgb(255 255 255 / 14%); border-radius: var(--bar-radius); box-shadow: 0 24px 48px -12px rgb(0 0 0 / calc(var(--shade, 1) * 100%)); touch-action: pan-y; }
    .drawer::before { content: ""; position: absolute; inset: 0; z-index: -1; border-radius: inherit; background: #1c1921; opacity: var(--shade, 1); transition: opacity .3s; }
    .drawer.pulling::before { transition: none; }
    .drawer[hidden], .drawer-scrim[hidden] { display: none; }
    html.drawer-open .bar { visibility: hidden; }
    /* On a wide screen the bar is the folded drawer: a tab as wide as the
       player panel, hanging from the top edge over the covers, which start at
       the top of the screen. */
    @media (min-width: 700px) {
      :root { --bar-bg: rgb(28 25 33 / 88%); --bar-radius: 0 0 24px 24px; }
      .bar, .drawer { max-width: 640px; margin: 0 auto; box-sizing: border-box; border: 1px solid rgb(255 255 255 / 12%); border-top: 0; }
      .bar { position: fixed; left: 0; right: 0; box-shadow: 0 14px 32px -14px #000; }
    }
    .drawer-foot { flex: none; cursor: pointer; display: flex; align-items: center; justify-content: space-between; gap: 1rem; min-height: 54px; user-select: none;
      padding: 0 max(16px, env(safe-area-inset-right)) 6px max(16px, env(safe-area-inset-left)); }
    /* On a wide screen the bar counts its padding and edge in its 54px; so
       does the foot. */
    @media (min-width: 700px) { .drawer-foot { min-height: 47px; } }
    /* The way to all artists sits at the right of the foot. The name, where
       the bar has it, gives way to it as the drawer opens. */
    .drawer-end { flex: 1; display: grid; justify-items: start; align-items: center; min-width: 0; }
    .drawer-end > .drawer-all { justify-self: end; }
    .drawer-end > * { grid-area: 1 / 1; max-width: 100%; transition: opacity .3s; }
    .drawer.pulling .drawer-end > * { transition: none; }
    .drawer-foot .bar-artist, .drawer-foot .bar-count { opacity: calc(1 - var(--shade, 1)); pointer-events: none; }
    .drawer-all { opacity: var(--shade, 1); color: var(--ink); text-decoration: none; white-space: nowrap; font-size: 1rem; }
    @media (hover: hover) { .drawer-all:hover { color: #ffa733; } }
    .drawer-label { display: flex; justify-content: space-between; margin: 14px 0 6px; padding: 0 16px; color: var(--muted); font-size: .65rem; font-weight: 750; letter-spacing: .12em; text-transform: uppercase; }
    .drawer-list { list-style: none; margin: 0; padding: 0 10px 10px; overflow-y: auto; overscroll-behavior: contain; }
    .drawer-list li + li { border-top: 1px solid rgb(255 255 255 / 7%); }
    .drawer-list li[hidden] { display: none; }
    .drawer-row { display: grid; grid-template-columns: 84px minmax(0, 1fr) 18px; gap: 14px; align-items: center; padding: 12px 8px; border-radius: 14px; text-decoration: none; }
    @media (hover: hover) { .drawer-row:hover { background: rgb(255 255 255 / 6%); } }
    .drawer-row[aria-current] { background: rgb(255 167 51 / 10%); }
    .drawer-row[aria-current] b, .drawer-row[aria-current] .drawer-go { color: #ffa733; }
    .drawer-text { display: grid; gap: 2px; min-width: 0; }
    .drawer-text b { font-family: var(--display); font-size: 1.12rem; font-weight: 750; line-height: 1.1; }
    .drawer-sub { font-size: .75rem; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .drawer-about { margin-top: 3px; font-size: .8rem; line-height: 1.35; color: #d9d3ca; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
    .drawer-go { color: var(--muted); font-size: 1.1rem; text-align: center; }
    .drawer-go::before { content: "›"; }
    .drawer-row[aria-current] .drawer-go::before { content: "✓"; font-size: .9rem; }
    .stack { position: relative; width: 84px; height: 60px; }
    .stack img { position: absolute; top: 0; width: 44px; height: 60px; object-fit: cover; clip-path: polygon(18% 0, 100% 0, 82% 100%, 0 100%); }
    .stack img:nth-child(2) { left: 20px; }
    .stack img:nth-child(3) { left: 40px; }
    html.drawer-open, html.drawer-open body { overflow: hidden; }
    /* The head of an artist's page, glowing in the colour of the latest cover. */
    .artist-head { position: relative; isolation: isolate; display: grid; gap: 8px; margin-top: -20px;
      padding: 44px max(16px, env(safe-area-inset-right)) 24px max(16px, env(safe-area-inset-left)); }
    .artist-head::before { content: ""; position: absolute; inset: 0; z-index: -1; pointer-events: none;
      background: radial-gradient(110% 120% at 12% 0%, var(--cover-color) 0%, transparent 72%); opacity: .9; }
    .artist-head[hidden] { display: none; }
    /* The bar takes no room there, so the head's text keeps clear of it. */
    @media (min-width: 700px) { .artist-head { margin-top: 0; padding-top: calc(78px + env(safe-area-inset-top)); } }
    .artist-eyebrow { margin: 0; color: #ffa733; font-size: .7rem; font-weight: 750; letter-spacing: .14em; text-transform: uppercase; }
    .artist-name { margin: 0; font: 800 clamp(2.5rem, 8vw, 4.8rem)/.92 var(--display); letter-spacing: -.045em; overflow-wrap: anywhere; }
    .artist-about { margin: 4px 0 0; max-width: 60ch; color: #e4ddd6; line-height: 1.5; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; }
    .artist-stats { margin: 0; color: var(--muted); font-size: .8rem; }
    .artist-more { margin: 4px 0 0; font-size: .8rem; }
    .artist-more a { color: var(--ink); }
    #mosaic { position: relative; overflow: hidden; transition: height .45s cubic-bezier(.2,.8,.2,1); }
    /* Until the script has laid out the covers, the mosaic holds the screen,
       so the catalog below does not flash up first and then jump away. */
    #mosaic:empty { min-height: 100vh; min-height: 100svh; }
    .tile { position: absolute; overflow: hidden; background: #111; cursor: pointer;
      transition: left .45s cubic-bezier(.2,.8,.2,1), top .45s cubic-bezier(.2,.8,.2,1), width .45s cubic-bezier(.2,.8,.2,1),
        height .45s cubic-bezier(.2,.8,.2,1), clip-path .45s cubic-bezier(.2,.8,.2,1); }
    .tile.leaving { pointer-events: none; }
    /* The band of light that sweeps across a cover as its track starts. */
    .shine { position: absolute; top: 0; bottom: 0; left: 0; width: 45%; pointer-events: none; transform: translateX(-100%);
      background: linear-gradient(90deg, transparent, rgb(255 255 255 / 10%) 35%, rgb(255 255 255 / 38%) 50%, rgb(255 255 255 / 10%) 65%, transparent);
      mix-blend-mode: screen; }
    .tile > img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transition: transform .5s cubic-bezier(.2,.7,.2,1); }
    .tile > img:not([src]) { visibility: hidden; }
    .tile::after { content: ""; position: absolute; inset: 0; pointer-events: none;
      background: linear-gradient(to top, rgb(0 0 0 / 82%) 0, rgb(0 0 0 / 35%) 34%, transparent 58%); }
    .new { position: absolute; z-index: 1; padding: 3px 7px; border-radius: 4px; background: var(--ink); color: #111;
      font-size: .625rem; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
    .meta { position: absolute; inset: auto 0 0 0; z-index: 1; display: flex; align-items: end; gap: 8px; }
    .copy { flex: 1; min-width: 0; display: grid; gap: 1px; text-decoration: none; }
    .artist { font-size: .625rem; font-weight: 700; letter-spacing: .09em; text-transform: uppercase; color: rgb(255 255 255 / 78%);
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .title { font-family: var(--display); font-size: .95rem; font-weight: 750; line-height: 1.15; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
    .big .artist { font-size: .75rem; }
    .big .title { font-size: clamp(1.6rem, 2.5vw, 2rem); letter-spacing: -.03em; }
    .play, .player-play { flex: 0 0 auto; display: grid; place-items: center; width: 40px; height: 40px; padding: 0; border: 0; border-radius: 50%;
      background: var(--accent, var(--ink)); color: #1b1110; cursor: pointer; box-shadow: 0 2px 10px rgb(0 0 0 / 40%); }
    .play svg, .player button svg { width: 20px; height: 20px; fill: currentColor; }
    .big .play { width: 52px; height: 52px; }
    .big .play svg { width: 24px; height: 24px; }
    @media (hover: hover) { .tile:not(.open):hover > img { transform: scale(1.05); } }
    /* The open tile: the playing track, unfolded in place. The shade covers
       only the lower part, so the cover itself shows. */
    .tile.open::after { background: linear-gradient(to top, rgb(0 0 0 / 88%) 0, rgb(0 0 0 / 55%) 30%, transparent 52%); }
    /* So the text reads on a busy cover: from the artist's name down, the
       cover fades to half black. The text block starts at the artist's
       name, so its background does the fade. */
    .open .meta { background: linear-gradient(to bottom, transparent 0, rgb(0 0 0 / 50%) 24px); }
    .open .artist { display: flex; align-items: center; gap: 6px; font-size: .7rem; color: var(--accent); }
    .eq { display: none; align-items: end; gap: 2px; height: 11px; }
    .eq i { width: 3px; height: 4px; border-radius: 1px; background: var(--accent); }
    .playing .eq { display: inline-flex; }
    .playing .eq i { animation: eq 1s ease-in-out infinite; }
    .playing .eq i:nth-child(2) { animation-delay: -.3s; }
    .playing .eq i:nth-child(3) { animation-delay: -.6s; }
    @keyframes eq { 0%, 100% { height: 3px; } 50% { height: 11px; } }
    .open .title { font-size: clamp(1.75rem, 2.6vw, 2.2rem); letter-spacing: -.03em; }
    .teaser { margin-top: 4px; font-size: .85rem; line-height: 1.4; color: #e4ddd6; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
    .tile-progress { display: flex; align-items: center; gap: 8px; margin-top: 10px; font-size: .7rem; color: #d0cad4; font-variant-numeric: tabular-nums; }
    .discover { justify-self: start; display: block; margin: 0; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    .discover:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; border-radius: 6px; }
    .discover .teaser { -webkit-line-clamp: 3; }
    .discover-link { font-weight: 700; white-space: nowrap; }
    @media (hover: hover) { .discover:hover .discover-link { text-decoration: underline; text-underline-offset: 3px; } }
    /* The back of a cover ("Upptäck historien"): in the open tile on wide
       screens, over the whole page on phones. */
    .tile.turned { cursor: default; }
    .tile.turned > :not(.back) { visibility: hidden; }
    .tile.turned::after { display: none; }
    /* The same glow in the track's cover colour as the player panel and the
       artist pages' Discover sheet. */
    .back { position: absolute; inset: 0; z-index: 3; overflow: hidden;
      background: radial-gradient(150% 70% at 50% 0%, var(--cover-color) 0%, var(--cover-color) 20%, #17151b 75%); }
    .tile .back { cursor: pointer; }
    .back-scroll { position: absolute; inset: 0; overflow-y: auto; overscroll-behavior: contain; padding: 20px 22px 28px; }
    /* A round, see-through back arrow floats at the right edge, level with
       the first heading (set from the script). */
    .back-turn { position: absolute; top: 50%; right: 28px; z-index: 2; display: grid; place-items: center; width: 44px; height: 44px; margin-top: -22px; padding: 0;
      border: 1px solid rgb(255 255 255 / 28%); border-radius: 50%; background: rgb(0 0 0 / 25%); -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px);
      color: var(--ink); cursor: pointer; }
    .back-turn svg { width: 20px; height: 20px; }
    @media (hover: hover) { .back-turn:hover { background: rgb(255 255 255 / 18%); } }
    /* The text keeps clear of the arrow; the strip of covers still runs to the edge. */
    .tile .back-scroll { padding-right: 84px; }
    .tile .back-strip { margin-right: -84px; padding-right: 84px; }
    .back-head { position: relative; display: flex; align-items: center; gap: 14px; }
    .back-thumb { flex: 0 0 64px; width: 64px; height: 64px; object-fit: cover; clip-path: polygon(7% 0, 100% 0, 93% 100%, 0 100%); }
    .back .artist { display: flex; align-items: center; gap: 6px; color: var(--accent); font-size: .7rem; }
    .back .eq { display: none; }
    body:has(.tile.playing) .back .eq { display: inline-flex; }
    body:has(.tile.playing) .back .eq i { animation: eq 1s ease-in-out infinite; }
    .back-title { margin: 2px 0 0; font-family: var(--display); font-size: 1.75rem; font-weight: 800; line-height: 1.02; letter-spacing: -.035em; overflow-wrap: anywhere; }
    .back-teaser { margin: 14px 0 0; color: #e4ddd6; }
    .back-remix { display: flex; align-items: center; gap: 12px; width: 100%; margin: 16px 0 0; padding: 8px 14px 8px 8px; border: 0; border-radius: 12px; background: rgb(0 0 0 / 30%); color: var(--ink); font: inherit; text-align: left; cursor: pointer; }
    .back-remix + .back-remix { margin-top: 8px; }
    @media (hover: hover) { .back-remix:hover { background: rgb(0 0 0 / 45%); } }
    .back-remix img { flex: 0 0 52px; width: 52px; height: 52px; object-fit: cover; clip-path: polygon(7% 0, 100% 0, 93% 100%, 0 100%); }
    .back-remix > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .back-remix small { display: block; color: #c9c2cf; font-size: .8rem; }
    .back-remix b { display: block; line-height: 1.25; }
    .back-remix > i { flex: 0 0 32px; display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; background: var(--accent); color: #1b1110; }
    .back-remix svg { width: 15px; height: 15px; fill: currentColor; }
    .back-section { margin-top: 24px; }
    .back-heading { margin: 0 0 8px; color: var(--accent); font-size: .7rem; font-weight: 750; letter-spacing: .1em; text-transform: uppercase; }
    .back-section p { margin: 0; color: #dcd6df; line-height: 1.6; }
    .back-section p + p { margin-top: 1em; }
    .back-lyrics p { white-space: pre-wrap; overflow-wrap: anywhere; }
    .back-facts { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 16px; margin: 0; font-size: .875rem; }
    .back-facts dt { color: #a39dab; }
    .back-facts dd { margin: 0; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
    .back-links { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
    .back-link { padding: 6px 12px; border-radius: 999px; background: rgb(0 0 0 / 35%); font-size: .8rem; text-decoration: none; }
    .back-artist { display: grid; padding-top: 22px; border-top: 1px solid rgb(255 255 255 / 14%); }
    .back-artist-name { margin: 0 0 8px; font-family: var(--display); font-size: 2.1rem; font-weight: 800; line-height: .95; letter-spacing: -.045em; }
    .back-about { font-size: .875rem; }
    /* The artist's other tracks scroll sideways, edge to edge, with room
       between the covers; "…" at the end leads to the artist's page. */
    .back-strip { display: flex; gap: 10px; margin: 14px -22px 0; padding: 0 22px 6px; overflow-x: auto; overscroll-behavior-x: contain;
      scroll-snap-type: x mandatory; scroll-padding-inline: 22px; scrollbar-width: thin; scrollbar-color: rgb(255 255 255 / 25%) transparent; }
    .back-page .back-strip { margin-inline: -20px; padding-inline: 20px; scroll-padding-inline: 20px; }
    .back-strip-item, .back-strip-more { flex: 0 0 auto; width: 124px; aspect-ratio: 1; scroll-snap-align: start; clip-path: polygon(5% 0, 100% 0, 95% 100%, 0 100%); }
    .back-strip-item { position: relative; padding: 0; border: 0; background: #111; cursor: pointer; }
    .back-strip-more { display: grid; place-items: center; background: rgb(255 255 255 / 9%); color: var(--ink);
      font: 800 2.4rem/1 var(--display); letter-spacing: .02em; text-decoration: none; }
    @media (hover: hover) { .back-strip-more:hover { background: rgb(255 255 255 / 16%); } }
    .back-strip-item img { display: block; width: 100%; height: 100%; object-fit: cover; }
    .back-strip-item span { position: absolute; right: 6px; bottom: 6px; display: grid; place-items: center; width: 26px; height: 26px; border-radius: 50%; background: var(--accent); color: #1b1110; }
    .back-strip-item svg { width: 13px; height: 13px; fill: currentColor; }
    /* Phone: the story is a sheet that slides up from the bottom and meets
       the player panel, over a dimmed page. */
    #story-page { position: fixed; inset: 0; z-index: 4; background: rgb(0 0 0 / 55%); }
    #story-page[hidden] { display: none; }
    .back.back-page { inset: auto max(8px, env(safe-area-inset-right)) max(8px, env(safe-area-inset-bottom)) max(8px, env(safe-area-inset-left));
      height: calc(100dvh - 64px - env(safe-area-inset-top)); max-width: 640px; margin: 0 auto; border: 1px solid var(--panel-edge); border-radius: 22px; }
    /* The grip line has a row of its own at the top of the sheet: the text
       scrolls below it, and a swipe down that starts there (or on the dimmed
       page above) closes the sheet however far the text is scrolled. */
    .back-page .back-scroll { top: 30px; padding: 8px 20px 150px;
      -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 14px); mask-image: linear-gradient(to bottom, transparent 0, #000 14px); }
    .back-grip { position: absolute; top: 0; left: 0; right: 0; z-index: 2; height: 30px; padding: 0; border: 0; background: none; cursor: grab; touch-action: none; }
    .back-grip::before { content: ""; position: absolute; top: 12px; left: 50%; width: 44px; height: 5px; margin-left: -22px; border-radius: 3px; background: rgb(255 255 255 / 45%); }
    .back-page { touch-action: pan-y; }
    .back-page .back-title { font-size: 2rem; }
    .back-head > div { flex: 1; min-width: 0; }
    html.story-page-open, html.story-page-open body { overflow: hidden; }
    /* The open cover: the controls, waveform and play button on one line,
       above the artist, title and teaser. */
    .open .meta { flex-direction: column; align-items: stretch; gap: 10px; }
    .tile-controls { display: flex; align-items: center; gap: 8px; }
    .tile-controls .tile-progress { flex: 1; min-width: 0; margin-top: 0; }
    /* The text lines up with where the waveform starts: the elapsed time
       gets a fixed column, and the text is indented by it and the gap. */
    .tile-controls .tile-elapsed { flex: 0 0 32px; }
    .open .copy { padding-left: 40px; }
    .open .play { width: 56px; height: 56px; }
    .open .play svg { width: 22px; height: 22px; }
    .artists { padding: 40px max(16px, env(safe-area-inset-right)) calc(48px + env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left)); }
    body.has-player main > section:last-of-type { padding-bottom: calc(150px + env(safe-area-inset-bottom)); }
    .artist-links { padding: 40px max(16px, env(safe-area-inset-right)) 0 max(16px, env(safe-area-inset-left)); }
    .artist-links[hidden] { display: none; }
    .catalog + .artist-links { padding-top: 0; }
    .catalog + .artist-links[hidden] + .artists { padding-top: 0; }
    :is(.artists, .artist-links) h2 { margin: 0 0 12px; font-size: .75rem; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
    .artists li[hidden], .catalog-artist[hidden] { display: none; }
    :is(.artists, .artist-links) ul { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 8px; }
    :is(.artists, .artist-links) li a { display: grid; padding: 10px 16px; border: 1px solid var(--rule); border-radius: 14px; text-decoration: none; }
    .artists .name { font-family: var(--display); font-weight: 750; }
    .artists .about { font-size: .85rem; color: var(--muted); }
    .catalog { padding: 40px max(16px, env(safe-area-inset-right)) 48px max(16px, env(safe-area-inset-left)); columns: 18rem; column-gap: 32px; }
    .catalog > h2 { column-span: all; margin: 0 0 12px; font-size: .75rem; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
    .catalog-artist { break-inside: avoid-column; margin-bottom: 20px; }
    .catalog h3 { margin: 0 0 6px; font-family: var(--display); font-size: 1.2rem; font-weight: 800; letter-spacing: -.03em; }
    .catalog h3 a { text-decoration: none; }
    .catalog ol { margin: 0; padding-left: 1.4em; color: var(--muted); font-size: .85rem; line-height: 1.5; }
    .catalog li a { color: var(--ink); text-decoration: none; }
    .catalog li a:hover { text-decoration: underline; }
    .catalog li span { display: none; }
    .catalog-more { margin: 6px 0 0; font-size: .85rem; }
    .catalog-more a { color: var(--muted); }
    /* The homepage shows the latest few of each artist, an artist's page all. */
    body[data-artist=""] .catalog-rest, body:not([data-artist=""]) :is(.catalog-more, .about-trakks) { display: none; }
    .about-trakks { max-width: 40rem; padding: 40px max(16px, env(safe-area-inset-right)) 0 max(16px, env(safe-area-inset-left)); }
    .about-trakks h2 { margin: 0 0 12px; font-size: .75rem; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
    .about-trakks p { margin: 0 0 10px; line-height: 1.55; }
    /* The share button after each track (added by trakks-mosaic.js): a small
       icon with a thumb-sized hit area that does not widen the line. */
    .share-track { display: inline-grid; place-items: center; width: 32px; height: 32px; margin: -8px 0 -8px 2px; padding: 0;
      border: 0; border-radius: 50%; background: none; color: var(--muted); vertical-align: middle; cursor: pointer; }
    .share-track svg { width: 15px; height: 15px; }
    .share-track:hover, .share-track:focus-visible { color: var(--ink); background: rgb(255 255 255 / 8%); }
    .share-track:focus-visible { outline: 2px solid var(--ink); outline-offset: -2px; }
    /* The notice after a copy: above the player when it is showing. */
    .share-notice { position: fixed; z-index: 7; left: 50%; bottom: calc(max(8px, env(safe-area-inset-bottom)) + 16px);
      max-width: min(92vw, 30rem); padding: 10px 16px; box-sizing: border-box; border-radius: 999px;
      background: var(--ink); color: #000; font-size: .9rem; font-weight: 600; text-align: center;
      opacity: 0; pointer-events: none; transform: translate(-50%, 8px); transition: opacity .2s, transform .2s; }
    body.has-player .share-notice { bottom: calc(max(8px, env(safe-area-inset-bottom)) + 116px + 12px); }
    .share-notice.is-shown { opacity: 1; transform: translate(-50%, 0); }
    .share-notice-url { display: block; margin-top: 4px; font-weight: 400; overflow-wrap: anywhere; user-select: all; }
    .share-notice.is-shown .share-notice-url { pointer-events: auto; }
    @media (prefers-reduced-motion: reduce) { .share-notice { transition: none; } }
    /* The player panel matches the compact player on the artist pages
       (src/styles.css, #teh-player): a progress row with the track's energy
       curve as waveform, then cover, title and the skip and play buttons. The
       panel glows in the cover's colour; the play button takes the accent. */
    @property --cover-color { syntax: "<color>"; inherits: true; initial-value: #26222d; }
    .player { --accent: var(--ink); position: fixed; z-index: 5; left: max(8px, env(safe-area-inset-left)); right: max(8px, env(safe-area-inset-right));
      bottom: max(8px, env(safe-area-inset-bottom)); max-width: 640px; height: 116px; margin: 0 auto; box-sizing: border-box;
      display: flex; flex-wrap: wrap; align-content: center; align-items: center; gap: 6px; padding: 0 8px 0 12px;
      border: 1px solid var(--panel-edge); border-radius: 22px; box-shadow: 0 8px 28px rgb(0 0 0 / 55%);
      background: radial-gradient(120% 140% at 8% 70%, var(--cover-color) 0%, var(--cover-color) 20%, var(--panel) 75%);
      transition: transform .45s cubic-bezier(.2,.9,.25,1.05), opacity .3s, --cover-color .6s ease; }
    .player[hidden] { display: none; }
    .player { z-index: 5; }
    /* Phone: when the track has a story, the top of its sheet peeks out
       from behind the panel, grip line and all, as a hint that a swipe up
       opens it. It fades out while the panel is away or the sheet open. */
    .player-peek { display: none; }
    @media (max-width: 899px) {
      .player-peek { display: block; position: fixed; z-index: 4; left: max(8px, env(safe-area-inset-left)); right: max(8px, env(safe-area-inset-right));
        bottom: calc(max(8px, env(safe-area-inset-bottom)) + 116px - 24px); max-width: 640px; height: 48px; margin: 0 auto; padding: 0; box-sizing: border-box;
        border: 1px solid var(--panel-edge); border-bottom: 0; border-radius: 22px 22px 0 0; cursor: grab; touch-action: none;
        /* A shade darker than the panel, so it reads as lying behind it. */
        background: linear-gradient(rgb(0 0 0 / 28%), rgb(0 0 0 / 28%)), radial-gradient(150% 300% at 50% 0%, var(--cover-color) 0%, var(--cover-color) 20%, #17151b 75%);
        opacity: 0; pointer-events: none; transition: opacity .25s, --cover-color .6s ease; }
      .player-peek::before { content: ""; position: absolute; top: 9px; left: 50%; width: 44px; height: 5px; margin-left: -22px; border-radius: 3px; background: rgb(255 255 255 / 45%); }
      body:not(.story-open) .player.has-story:not([hidden]):not(.tucked) + .player-peek { opacity: 1; pointer-events: auto; }
      body.has-player main > section:last-of-type { padding-bottom: calc(180px + env(safe-area-inset-bottom)); }
    }
    /* While the open tile's controls are on screen the panel waits below the
       bottom edge, and it slides up as soon as they scroll away. */
    .player.tucked { transform: translateY(calc(100% + 32px)); opacity: 0; pointer-events: none;
      transition: transform .35s cubic-bezier(.4,0,1,1), opacity .25s .1s, --cover-color .6s ease; }
    .player-progress { flex: 0 0 100%; display: flex; align-items: center; gap: 10px; padding: 0 6px 0 2px; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
    .player-seek-wrap, .seek-wrap { position: relative; flex: 1; min-width: 0; display: flex; align-items: center; }
    .player-wave, .wave { position: absolute; inset: 1px 0; width: 100%; height: calc(100% - 2px); display: none; pointer-events: none; }
    .has-wave .player-wave, .has-wave .wave { display: block; }
    .player-seek, .seek { --progress: 0%; flex: 1; width: 100%; min-width: 0; height: 32px; margin: 0; background: transparent; appearance: none; -webkit-appearance: none; cursor: pointer; touch-action: none; }
    .player-seek::-webkit-slider-runnable-track, .seek::-webkit-slider-runnable-track { height: 4px; border-radius: 2px; background: linear-gradient(to right, var(--accent) var(--progress), var(--rule) var(--progress)); }
    .player-seek::-moz-range-track, .seek::-moz-range-track { height: 4px; border-radius: 2px; background: var(--rule); }
    .player-seek::-moz-range-progress, .seek::-moz-range-progress { height: 4px; border-radius: 2px; background: var(--accent); }
    .player-seek::-webkit-slider-thumb, .seek::-webkit-slider-thumb { -webkit-appearance: none; width: 16px; height: 16px; margin-top: -6px; border-radius: 50%; background: #fff; }
    .player-seek::-moz-range-thumb, .seek::-moz-range-thumb { width: 16px; height: 16px; border: 0; border-radius: 50%; background: #fff; }
    .player-seek:disabled, .seek:disabled { cursor: default; opacity: .45; }
    /* On a touch screen the panel's bar leaves touches to the script, which
       tells a seek from a swipe up to the story. */
    @media (pointer: coarse) { .player-seek { pointer-events: none; } }
    .player-seek:disabled::-webkit-slider-thumb, .seek:disabled::-webkit-slider-thumb { visibility: hidden; }
    .player-seek:disabled::-moz-range-thumb, .seek:disabled::-moz-range-thumb { visibility: hidden; }
    .has-wave .player-seek::-webkit-slider-runnable-track, .has-wave .seek::-webkit-slider-runnable-track { background: transparent; }
    .has-wave .player-seek::-moz-range-track, .has-wave .player-seek::-moz-range-progress, .has-wave .seek::-moz-range-track, .has-wave .seek::-moz-range-progress { background: transparent; }
    .has-wave .player-seek::-webkit-slider-thumb, .has-wave .seek::-webkit-slider-thumb { opacity: 0; }
    .has-wave .player-seek::-moz-range-thumb, .has-wave .seek::-moz-range-thumb { opacity: 0; }
    .has-wave .player-seek:focus-visible, .has-wave .seek:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
    .has-wave:has(.player-seek:disabled) .player-wave, .has-wave:has(.seek:disabled) .wave { opacity: .45; }
    .player-now { flex: 1; min-width: 0; display: grid; grid-template-columns: 44px minmax(0, 1fr); column-gap: 12px; align-items: center; text-decoration: none; }
    .player-now img { grid-row: 1 / 3; width: 44px; height: 44px; border-radius: 6px; object-fit: cover; }
    .player-title { align-self: end; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .player-artist { align-self: start; font-size: .8rem; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .player-controls { flex: 0 0 auto; display: flex; align-items: center; gap: 2px; }
    .player-skip { display: grid; place-items: center; width: 44px; height: 48px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--ink); cursor: pointer; }
    .player-skip svg { width: 24px; height: 24px; }
    .player-play { width: 56px; height: 56px; box-shadow: none; }
    .player-play svg { width: 22px; height: 22px; }
    @media (prefers-reduced-motion: reduce) { .tile, .tile > img, #mosaic, .player, .player.tucked { transition: none; } .playing .eq i { animation: none; height: 8px; } }
${await sceneStyles()}  </style>
</head>
<body data-artist="${escape(current?.slug || "")}" data-home-title="${escape(HOME_TITLE)}"${domain ? ` data-home="${escape(current.slug)}"` : ""}>
  <header class="bar">
    <a class="bar-home" href="${trakksHome}" aria-label="${t.homeLabel}"><${current ? "p" : "h1"} class="wordmark">${WORDMARK}</${current ? "p" : "h1"}></a>
    <p class="bar-count"${hidden(!current)}>${escape(everyone)}</p>
    <p class="bar-artist"${hidden(current)}>${escape(current?.name || "")}</p>
    <button class="bar-grip" type="button" aria-controls="artist-drawer" aria-expanded="false" aria-label="${t.showArtists}"></button>
  </header>
  <div class="drawer-scrim" hidden></div>
  <nav class="drawer" id="artist-drawer" aria-label="${t.artistsLabel}" hidden>
    <p class="drawer-label"><span>${t.artistsLabel}</span><span>${t.newestFirst}</span></p>
    <ul class="drawer-list">
      ${drawerRows}
    </ul>
    <div class="drawer-foot"><span class="wordmark" aria-hidden="true">${WORDMARK}</span><span class="drawer-end"><span class="bar-count" aria-hidden="true"${hidden(!current)}>${escape(everyone)}</span><span class="bar-artist" aria-hidden="true"${hidden(current)}>${escape(current?.name || "")}</span><a class="drawer-all" href="${trakksHome}">${t.allArtists}...</a></span></div>
    <button class="drawer-grip" type="button" aria-label="${t.closeArtists}"></button>
  </nav>
  <main>
    ${heads}
    <div id="mosaic" aria-label="${t.tracksLabel}"></div>
    ${aboutTrakks}${hasTracks ? `<section class="catalog" aria-labelledby="catalog-heading">
      <h2 id="catalog-heading">${current ? t.catalogArtist : t.catalogAll}</h2>
      ${catalog}
    </section>` : ""}
    <section class="artist-links" aria-labelledby="links-heading"${hidden(currentLinks.length)}>
      <h2 id="links-heading">${t.artistLinks}</h2>
      <ul>${currentLinks.map(({ label, url }) => `<li><a href="${escape(url)}" rel="noopener">${escape(label)}</a></li>`).join("")}</ul>
    </section>
    <section class="artists" aria-labelledby="artists-heading">
      <h2 id="artists-heading">${current ? t.moreArtists : t.artistsLabel}</h2>
      ${artists.length ? `<ul>
        <li data-artist=""${hidden(current && !domain)}><a href="${trakksHome}"><span class="name">${t.allArtists}</span><span class="about">${escape(totals)}</span></a></li>
        ${artistItems}
      </ul>` : `<p>${t.noArtists}</p>`}
    </section>
  </main>
  <section id="story-page" aria-label="${t.story}" hidden></section>
  <footer class="player" id="player" hidden>
    <div class="player-progress"><span class="player-elapsed">0:00</span><span class="player-seek-wrap"><canvas class="player-wave" aria-hidden="true"></canvas><input class="player-seek" type="range" min="0" max="0" step="0.1" value="0" aria-label="${t.seek}" disabled></span><span class="player-length">0:00</span></div>
    <a class="player-now" href="/"><img alt=""><span class="player-title"></span><span class="player-artist"></span></a>
    <div class="player-controls" role="group" aria-label="${t.playback}">
      <button class="player-skip player-prev" type="button" aria-label="${t.previous}">${PREVIOUS_ICON}</button>
      <button class="player-play" type="button" aria-label="${t.play}"></button>
      <button class="player-skip player-next" type="button" aria-label="${t.next}">${NEXT_ICON}</button>
    </div>
  </footer>
  <button class="player-peek" type="button" aria-label="${t.discover}" tabindex="-1"></button>
  <div id="scene" role="dialog" aria-label="${t.scene}" hidden>
    <div class="scene-blur"></div><div class="scene-shots"></div><div class="scene-dim"></div><div class="scene-shade"></div>
    <div class="scene-text"></div>
    <div class="scene-top"><b class="scene-title"></b><span class="scene-artist"></span><div class="scene-linked"></div></div>
    <div class="scene-controls" role="group" aria-label="${t.playback}">
      <div class="scene-buttons"><button class="scene-prev" type="button" aria-label="${t.previous}">${PREVIOUS_ICON}</button><button class="player-play scene-play" type="button" aria-label="${t.play}"></button><button class="scene-next" type="button" aria-label="${t.next}">${NEXT_ICON}</button></div>
      <span class="seek-wrap"><canvas class="wave" aria-hidden="true"></canvas><input class="seek" type="range" min="0" max="0" step="0.1" value="0" aria-label="${t.seek}" disabled></span></div>
  </div>
  <div id="scene-ask" role="dialog" aria-modal="true" aria-label="${t.scene}" inert><button class="scene-yes" type="button">${t.stepInside}</button><button class="scene-no" type="button" aria-label="${t.cancel}"><i></i><i></i></button></div>
  <button id="assistant" type="button" hidden><i></i><i></i><i></i></button>
  <script type="application/json" id="trakks-tracks">${scriptJson(ordered)}</script>
  <script type="application/json" id="trakks-artists">${scriptJson(artistCards)}</script>${moved.length ? `
  <script type="application/json" id="trakks-moved">${scriptJson(Object.fromEntries(moved.map(({ id, player }) => [id, player])))}</script>` : ""}
  <script type="module">
${await mosaicScript()}
  </script>
</body>
</html>
`);
}
