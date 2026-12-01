import { readFile } from "node:fs/promises";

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

/** Keeps only well-formed tracks whose media lives on the media origin. */
export function normalizeTracks(playlist, artist, mediaOrigin) {
  const origin = new URL(mediaOrigin).origin;
  const onMedia = (value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && url.origin === origin ? url.href : null;
    } catch {
      return null;
    }
  };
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
    const date = typeof item.release?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.release.date)
      ? item.release.date : null;
    tracks.push({
      id,
      title,
      artist: artist.name,
      href: `${artist.href}?track=${encodeURIComponent(id)}`,
      cover,
      audio,
      duration: typeof item.duration === "number" && item.duration > 0 ? Math.round(item.duration) : 0,
      teaser: typeof item.teaser === "string" ? item.teaser.trim().slice(0, 300) : "",
      // The back of the cover ("Upptäck historien"): story, lyrics file,
      // credits, release facts and listening links.
      story: typeof item.story === "string" ? item.story.trim().slice(0, 6000) : "",
      lyrics: onMedia(item.lyrics),
      credits: typeof item.credits === "string" ? item.credits.trim().slice(0, 300) : "",
      release: releaseFacts(item.release),
      links: listeningLinks(item.links),
      artistSlug: artist.slug,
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
  return `${await read("../../src/mosaic.js")}\n${await read("./trakks-mosaic.js")}`;
};

/** JSON for a <script type="application/json"> block. */
const scriptJson = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

export async function renderDirectoryPage(artists) {
  const tracks = artists.flatMap((artist) => artist.tracks || []);
  // The artist card on the back of a cover.
  const artistCards = artists.map(({ slug, name, tagline, bio, href, tracks: own = [] }) => ({
    slug, name, href, count: own.length,
    about: (bio?.split(/\r?\n\s*\r?\n/, 1)[0] || tagline || "").trim().slice(0, 600)
  }));
  const artistItems = artists.map(({ name, tagline, bio, href }) => {
    const description = tagline || bio?.split(/\r?\n\s*\r?\n/, 1)[0];
    return `<li><a href="${escape(href)}"><span class="name">${escape(name)}</span>` +
      `${description ? `<span class="about">${escape(description)}</span>` : ""}</a></li>`;
  }).join("\n        ");
  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  return `<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="description" content="Upptäck artisterna och deras musik på Trakks.">
  <meta name="theme-color" content="#000000">
  <link rel="canonical" href="https://trakks.org/">
  <title>Trakks</title>
  <style>
    :root { color-scheme: dark; --ink: #f8f5ef; --muted: #c1bbc4; --panel: #26222d; --panel-edge: #4a4453; --rule: #39343e;
      font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: #000; color: var(--ink); }
    /* No scroll anchoring: when a tile unfolds the others move, and the
       browser would otherwise shift the page to follow one of them. */
    html { overflow-anchor: none; }
    body { margin: 0; }
    a { color: inherit; }
    :focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
    .bar { position: sticky; top: 0; z-index: 4; display: flex; align-items: center; justify-content: space-between; gap: 1rem;
      min-height: 54px; padding: env(safe-area-inset-top) max(16px, env(safe-area-inset-right)) 0 max(16px, env(safe-area-inset-left));
      background: rgb(0 0 0 / 72%); -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px); }
    .bar h1 { margin: 0; font-family: Georgia, "Times New Roman", serif; font-size: 1.75rem; letter-spacing: -.06em; }
    .bar p { margin: 0; font-size: .75rem; color: var(--muted); font-variant-numeric: tabular-nums; }
    #mosaic { position: relative; overflow: hidden; transition: height .45s cubic-bezier(.2,.8,.2,1); }
    .tile { position: absolute; overflow: hidden; background: #111;
      transition: left .45s cubic-bezier(.2,.8,.2,1), top .45s cubic-bezier(.2,.8,.2,1), width .45s cubic-bezier(.2,.8,.2,1),
        height .45s cubic-bezier(.2,.8,.2,1), clip-path .45s cubic-bezier(.2,.8,.2,1); }
    .tile > img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transition: transform .5s cubic-bezier(.2,.7,.2,1); }
    .tile::after { content: ""; position: absolute; inset: 0; pointer-events: none;
      background: linear-gradient(to top, rgb(0 0 0 / 82%) 0, rgb(0 0 0 / 35%) 34%, transparent 58%); }
    .new { position: absolute; z-index: 1; padding: 3px 7px; border-radius: 4px; background: var(--ink); color: #111;
      font-size: .625rem; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
    .meta { position: absolute; inset: auto 0 0 0; z-index: 1; display: flex; align-items: end; gap: 8px; }
    .copy { flex: 1; min-width: 0; display: grid; gap: 1px; text-decoration: none; }
    a.copy::before { content: ""; position: absolute; inset: -100vh -100vw 0; z-index: -1; }
    .artist { font-size: .625rem; font-weight: 700; letter-spacing: .09em; text-transform: uppercase; color: rgb(255 255 255 / 78%);
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .title { font-size: .95rem; font-weight: 750; line-height: 1.15; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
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
    .discover { justify-self: start; display: inline-flex; align-items: center; gap: 4px; margin-top: 12px; height: 34px; padding: 0 16px; border: 0;
      border-radius: 24px; background: #fff; color: #080808; font: 750 .8rem/1 system-ui, -apple-system, sans-serif; cursor: pointer; }
    .discover svg { width: 14px; height: 14px; }
    /* The back of a cover ("Upptäck historien"): in the open tile on wide
       screens, over the whole page on phones. */
    .tile.turned > :not(.back) { visibility: hidden; }
    .tile.turned::after { display: none; }
    .back { position: absolute; inset: 0; z-index: 3; overflow: hidden; background: color-mix(in oklab, var(--cover-color), #000 45%); }
    .back::before { content: ""; position: absolute; inset: -40px; background: var(--cover-color); opacity: .55; filter: blur(30px); }
    .back-scroll { position: absolute; inset: 0; overflow-y: auto; overscroll-behavior: contain; padding: 20px 22px 28px; }
    .back-turn { position: absolute; top: 12px; right: 14px; z-index: 2; display: inline-flex; align-items: center; gap: 6px; height: 34px; padding: 0 14px;
      border: 0; border-radius: 999px; background: rgb(255 255 255 / 14%); -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px);
      color: var(--ink); font: 650 .78rem/1 system-ui, -apple-system, sans-serif; cursor: pointer; }
    .back-turn svg { width: 14px; height: 14px; }
    .back-head { position: relative; display: flex; align-items: center; gap: 14px; padding-right: 130px; }
    .back-thumb { flex: 0 0 64px; width: 64px; height: 64px; object-fit: cover; clip-path: polygon(7% 0, 100% 0, 93% 100%, 0 100%); }
    .back .artist { display: flex; align-items: center; gap: 6px; color: var(--accent); font-size: .7rem; }
    .back .eq { display: none; }
    body:has(.tile.playing) .back .eq { display: inline-flex; }
    body:has(.tile.playing) .back .eq i { animation: eq 1s ease-in-out infinite; }
    .back-title { margin: 2px 0 0; font-size: 1.75rem; font-weight: 800; line-height: 1.02; letter-spacing: -.035em; overflow-wrap: anywhere; }
    .back-chips { display: flex; flex-wrap: wrap; gap: 8px; margin: 18px 0 4px; }
    .back-chip { padding: 6px 14px; border: 1px solid rgb(255 255 255 / 22%); border-radius: 999px; background: none; color: var(--ink);
      font: 650 .8rem/1.2 system-ui, -apple-system, sans-serif; cursor: pointer; }
    .back-chip:hover { background: var(--ink); color: #111; }
    .back-teaser { margin: 14px 0 0; color: #e4ddd6; }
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
    .back-artist-name { margin: 0 0 8px; font-family: Georgia, "Times New Roman", serif; font-size: 2.1rem; line-height: .95; letter-spacing: -.055em; }
    .back-about { font-size: .875rem; }
    .back-strip { display: grid; grid-template-columns: repeat(4, 1fr); margin-top: 14px; }
    .back-strip-item { position: relative; padding: 0; border: 0; aspect-ratio: 1; background: #111; cursor: pointer; }
    .back-strip-item:nth-child(odd) { clip-path: polygon(0 0, 100% 0, 95% 100%, 0 100%); }
    .back-strip-item:nth-child(even) { clip-path: polygon(5% 0, 100% 0, 100% 100%, 0 100%); margin-left: -4%; width: 104%; }
    .back-strip-item img { display: block; width: 100%; height: 100%; object-fit: cover; }
    .back-strip-item span { position: absolute; right: 6px; bottom: 6px; display: grid; place-items: center; width: 26px; height: 26px; border-radius: 50%; background: var(--accent); color: #1b1110; }
    .back-strip-item svg { width: 13px; height: 13px; fill: currentColor; }
    .back-all { justify-self: start; display: inline-flex; align-items: center; height: 36px; margin-top: 14px; padding: 0 16px; border-radius: 24px;
      background: #fff; color: #080808; font-size: .8rem; font-weight: 750; text-decoration: none; }
    #story-page { position: fixed; inset: 0; z-index: 4; background: #0b0a0d; }
    #story-page[hidden] { display: none; }
    .back-page .back-scroll { padding: 0 18px 170px; }
    .back-cover { display: block; width: calc(100% + 36px); margin: 0 -18px -64px; aspect-ratio: 1; object-fit: cover;
      clip-path: polygon(0 0, 100% 0, 100% 92%, 0 100%); -webkit-mask: linear-gradient(to bottom, #000 55%, transparent 100%); mask: linear-gradient(to bottom, #000 55%, transparent 100%); }
    .back-page .back-head { padding-right: 0; }
    .back-page .back-title { font-size: 2.1rem; }
    .back-page .back-turn { top: calc(14px + env(safe-area-inset-top)); background: rgb(0 0 0 / 55%); }
    html.story-page-open, html.story-page-open body { overflow: hidden; }
    .open .play { width: 56px; height: 56px; }
    .open .play svg { width: 22px; height: 22px; }
    .artists { padding: 40px max(16px, env(safe-area-inset-right)) calc(48px + env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left)); }
    body.has-player .artists { padding-bottom: calc(150px + env(safe-area-inset-bottom)); }
    .artists h2 { margin: 0 0 12px; font-size: .75rem; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
    .artists ul { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 8px; }
    .artists li a { display: grid; padding: 10px 16px; border: 1px solid var(--rule); border-radius: 14px; text-decoration: none; }
    .artists .name { font-weight: 700; }
    .artists .about { font-size: .85rem; color: var(--muted); }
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
  </style>
</head>
<body>
  <header class="bar">
    <h1>Trakks</h1>
    <p>${escape(count(tracks.length, "spår", "spår"))} · ${escape(count(artists.length, "artist", "artister"))}</p>
  </header>
  <main>
    <div id="mosaic" aria-label="Spår från artisterna"></div>
    <section class="artists" aria-labelledby="artists-heading">
      <h2 id="artists-heading">Artister</h2>
      ${artists.length ? `<ul>
        ${artistItems}
      </ul>` : "<p>Här visas artisterna när deras musik är publicerad.</p>"}
    </section>
  </main>
  <section id="story-page" aria-label="Berättelse" hidden></section>
  <footer class="player" id="player" hidden>
    <div class="player-progress"><span class="player-elapsed">0:00</span><span class="player-seek-wrap"><canvas class="player-wave" aria-hidden="true"></canvas><input class="player-seek" type="range" min="0" max="0" step="0.1" value="0" aria-label="Position i spåret" disabled></span><span class="player-length">0:00</span></div>
    <a class="player-now" href="/"><img alt=""><span class="player-title"></span><span class="player-artist"></span></a>
    <div class="player-controls" role="group" aria-label="Uppspelning">
      <button class="player-skip player-prev" type="button" aria-label="Föregående spår"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="2.5" height="14" rx="1"/><path d="M19 5.8v12.4a1 1 0 0 1-1.5.86L9 13.86a1 1 0 0 1 0-1.72l8.5-5.2A1 1 0 0 1 19 5.8z"/></svg></button>
      <button class="player-play" type="button" aria-label="Spela"></button>
      <button class="player-skip player-next" type="button" aria-label="Nästa spår"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="16.5" y="5" width="2.5" height="14" rx="1"/><path d="M5 5.8v12.4a1 1 0 0 0 1.5.86L15 13.86a1 1 0 0 0 0-1.72l-8.5-5.2A1 1 0 0 0 5 5.8z"/></svg></button>
    </div>
  </footer>
  <script type="application/json" id="trakks-tracks">${scriptJson(tracks)}</script>
  <script type="application/json" id="trakks-artists">${scriptJson(artistCards)}</script>
  <script type="module">
${await mosaicScript()}
  </script>
</body>
</html>
`;
}
