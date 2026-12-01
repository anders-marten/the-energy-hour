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

const mosaicScript = async () => (await readFile(new URL("./trakks-mosaic.js", import.meta.url), "utf8"))
  .replace(/^export /gm, "");

/** JSON for a <script type="application/json"> block. */
const scriptJson = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

export async function renderDirectoryPage(artists) {
  const tracks = artists.flatMap((artist) => artist.tracks || []);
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
    body { margin: 0; }
    a { color: inherit; }
    :focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
    .bar { position: sticky; top: 0; z-index: 4; display: flex; align-items: center; justify-content: space-between; gap: 1rem;
      min-height: 54px; padding: env(safe-area-inset-top) max(16px, env(safe-area-inset-right)) 0 max(16px, env(safe-area-inset-left));
      background: rgb(0 0 0 / 72%); -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px); }
    .bar h1 { margin: 0; font-family: Georgia, "Times New Roman", serif; font-size: 1.75rem; letter-spacing: -.06em; }
    .bar p { margin: 0; font-size: .75rem; color: var(--muted); font-variant-numeric: tabular-nums; }
    #mosaic { position: relative; overflow: hidden; }
    .tile { position: absolute; overflow: hidden; background: #111; }
    .tile img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transition: transform .5s cubic-bezier(.2,.7,.2,1); }
    .tile::after { content: ""; position: absolute; inset: 0; pointer-events: none;
      background: linear-gradient(to top, rgb(0 0 0 / 82%) 0, rgb(0 0 0 / 35%) 34%, transparent 58%); }
    .tile.current::before { content: ""; position: absolute; inset: 0; z-index: 2; pointer-events: none; box-shadow: inset 0 0 0 3px var(--ink); }
    .new { position: absolute; z-index: 1; padding: 3px 7px; border-radius: 4px; background: var(--ink); color: #111;
      font-size: .625rem; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
    .meta { position: absolute; inset: auto 0 0 0; z-index: 1; display: flex; align-items: end; gap: 8px; }
    .meta a { flex: 1; min-width: 0; display: grid; gap: 1px; text-decoration: none; }
    .meta a::before { content: ""; position: absolute; inset: -100vh -100vw 0; z-index: -1; }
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
    @media (hover: hover) { .tile:hover img { transform: scale(1.05); } }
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
      background: radial-gradient(120% 140% at 8% 70%, var(--cover-color) 0%, var(--cover-color) 20%, var(--panel) 75%); transition: --cover-color .6s ease; }
    .player[hidden] { display: none; }
    .player-progress { flex: 0 0 100%; display: flex; align-items: center; gap: 10px; padding: 0 6px 0 2px; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
    .player-seek-wrap { position: relative; flex: 1; min-width: 0; display: flex; align-items: center; }
    .player-wave { position: absolute; inset: 1px 0; width: 100%; height: calc(100% - 2px); display: none; pointer-events: none; }
    .has-wave .player-wave { display: block; }
    .player-seek { --progress: 0%; flex: 1; width: 100%; min-width: 0; height: 32px; margin: 0; background: transparent; appearance: none; -webkit-appearance: none; cursor: pointer; touch-action: none; }
    .player-seek::-webkit-slider-runnable-track { height: 4px; border-radius: 2px; background: linear-gradient(to right, var(--accent) var(--progress), var(--rule) var(--progress)); }
    .player-seek::-moz-range-track { height: 4px; border-radius: 2px; background: var(--rule); }
    .player-seek::-moz-range-progress { height: 4px; border-radius: 2px; background: var(--accent); }
    .player-seek::-webkit-slider-thumb { -webkit-appearance: none; width: 16px; height: 16px; margin-top: -6px; border-radius: 50%; background: #fff; }
    .player-seek::-moz-range-thumb { width: 16px; height: 16px; border: 0; border-radius: 50%; background: #fff; }
    .player-seek:disabled { cursor: default; opacity: .45; }
    .player-seek:disabled::-webkit-slider-thumb { visibility: hidden; }
    .player-seek:disabled::-moz-range-thumb { visibility: hidden; }
    .has-wave .player-seek::-webkit-slider-runnable-track { background: transparent; }
    .has-wave .player-seek::-moz-range-track, .has-wave .player-seek::-moz-range-progress { background: transparent; }
    .has-wave .player-seek::-webkit-slider-thumb { opacity: 0; }
    .has-wave .player-seek::-moz-range-thumb { opacity: 0; }
    .has-wave .player-seek:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
    .has-wave:has(.player-seek:disabled) .player-wave { opacity: .45; }
    .player-now { flex: 1; min-width: 0; display: grid; grid-template-columns: 44px minmax(0, 1fr); column-gap: 12px; align-items: center; text-decoration: none; }
    .player-now img { grid-row: 1 / 3; width: 44px; height: 44px; border-radius: 6px; object-fit: cover; }
    .player-title { align-self: end; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .player-artist { align-self: start; font-size: .8rem; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .player-controls { flex: 0 0 auto; display: flex; align-items: center; gap: 2px; }
    .player-skip { display: grid; place-items: center; width: 44px; height: 48px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--ink); cursor: pointer; }
    .player-skip svg { width: 24px; height: 24px; }
    .player-play { width: 56px; height: 56px; box-shadow: none; }
    .player-play svg { width: 22px; height: 22px; }
    @media (prefers-reduced-motion: reduce) { .tile img, .player { transition: none; } }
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
  <script type="module">
${await mosaicScript()}
  </script>
</body>
</html>
`;
}
