// Cover mosaic and mini player for the Trakks homepage.
//
// build-trakks-directory.js inlines src/mosaic.js and this file into the
// static index.html as one module script (import lines and `export` keywords
// stripped). The layout itself lives in src/mosaic.js, shared with the artist
// pages.
//
// Pressing play on a cover unfolds it in place into a big tile with its text,
// waveform and controls. While that tile's controls are on screen the player
// panel waits below the bottom edge; when they scroll away it slides up.
//
// The same page is every artist's page: with an artist chosen (in the drawer
// behind the Trakks bar, or from a link) the mosaic shows only their tracks
// and the address becomes /<artist>/, without loading a new page, so the
// music keeps playing.
import { weightedOrder, keepTogether, unitsFor, pack, layout, tileStyle, isNew, waveBars, controlsOnScreen } from "../../src/mosaic.js";
import { startScene } from "./trakks-scene.js";

// The same icons as the artist pages (src/app.js).
const PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.6v12.8a1 1 0 0 0 1.53.85l10-6.4a1 1 0 0 0 0-1.7l-10-6.4A1 1 0 0 0 8 5.6z"/></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.2"/><rect x="14" y="5" width="4" height="14" rx="1.2"/></svg>';
// The open cover's text keeps a little more room above the cut edge.
const metaPadding = (insets, open) => `padding:0 ${insets.right}px ${insets.bottom + (open ? 8 : 0)}px ${insets.left}px`;
const WAVE_BAR = 3;
const WAVE_GAP = 2;

// The page's language: Swedish on trakks.org, English on an artist's own
// domain (<html lang="en">, see trakks-directory-page.js).
const english = typeof document !== "undefined" && document.documentElement.lang === "en";
const say = (sv, en) => (english ? en : sv);

// The share icon (a box with an arrow out of it) for the track index.
const SHARE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7.5 7.5 12 3l4.5 4.5M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/**
 * How a track's link is shared from the track index: a phone or tablet
 * (a coarse pointer) with the Web Share API opens its share sheet, where
 * "Copy" is one of the choices; elsewhere the link goes to the clipboard
 * and a notice says so.
 */
export function shareMode({ coarsePointer, canShare }) {
  return coarsePointer && canShare ? "share" : "copy";
}

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/**
 * The phone's lock screen and control centre: previous and next track, and
 * dragging along the time line. iOS shows either the track buttons or its own
 * ten-second skips in the same places, and showed the skips when the handlers
 * were only set before anything had played. So they are set again every time
 * the audio starts, with the skips turned off. Play and pause are left to the
 * browser, which can run them even when the page is asleep.
 */
export function lockScreenControls(mediaSession, audio, { previous, next }) {
  const handlers = {
    seekbackward: null,
    seekforward: null,
    previoustrack: () => previous(),
    nexttrack: () => next(),
    seekto: ({ seekTime }) => {
      if (Number.isFinite(seekTime)) audio.currentTime = seekTime;
    }
  };
  const register = () => {
    for (const [action, handler] of Object.entries(handlers)) {
      // A browser throws on an action it does not know.
      try { mediaSession.setActionHandler(action, handler); } catch {}
    }
  };
  register();
  audio.addEventListener("playing", register);
}

/**
 * Gets the sound going again when the page comes back into view. Play pressed
 * on an iPhone's lock screen a while after a pause starts the audio element
 * but gives no sound: it says it is playing while its time stands still, until
 * it is paused and played again. Audio that is really paused is left alone.
 */
export function resumeStalled(audio, page, { wait = 1000, onFail = () => {} } = {}) {
  const meantToPlay = () => !page.hidden && !audio.paused && !audio.ended;
  let timer = 0;
  page.addEventListener("visibilitychange", () => {
    clearTimeout(timer);
    if (!meantToPlay()) return;
    const from = audio.currentTime;
    timer = setTimeout(() => {
      if (!meantToPlay() || audio.currentTime !== from) return;
      audio.pause();
      audio.play().catch(onFail);
    }, wait);
  });
}

// An old ?track=<id> link to a track that now belongs to another artist
// (scripts/moved-tracks.js) goes on to that artist's page.
function movedLocation() {
  const moved = JSON.parse(document.getElementById("trakks-moved")?.textContent || "{}");
  const id = new URLSearchParams(location.search).get("track");
  return id && Object.hasOwn(moved, id) ? moved[id] : null;
}

function boot() {
  const movedTo = movedLocation();
  if (movedTo) {
    location.replace(movedTo);
    return;
  }
  const dataElement = document.getElementById("trakks-tracks");
  const root = document.getElementById("mosaic");
  if (!dataElement || !root) return;
  const tracks = JSON.parse(dataElement.textContent);
  if (!tracks.length) return;
  const artists = JSON.parse(document.getElementById("trakks-artists")?.textContent || "[]");

  const now = Date.now();
  let homeOrder = weightedOrder(tracks, now);
  // The page opens on the latest release, which the build puts first in the
  // data and preloads the cover of (see trakks-directory-page.js).
  homeOrder.unshift(...homeOrder.splice(homeOrder.indexOf(tracks[0]), 1));
  // A song's remixes and other versions are shown next to it.
  homeOrder = keepTogether(homeOrder);
  // An artist's page shows their tracks newest first, as in their playlist.
  const orderFor = (slug) => (slug ? keepTogether(tracks.filter((track) => track.artistSlug === slug)) : homeOrder);
  let filter = artists.some((artist) => artist.slug === document.body.dataset.artist) ? document.body.dataset.artist : null;
  let order = orderFor(filter);
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const audio = new Audio();
  audio.preload = "none";
  trackListening(audio);
  // Tells iOS that this is a music player, in case that helps it keep the
  // audio through pauses and phone calls. Other browsers lack the setting.
  try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch {}

  const player = document.getElementById("player");
  const $ = (selector) => player.querySelector(selector);
  const nowLink = $(".player-now");
  const nowCover = $(".player-now img");
  const nowTitle = $(".player-title");
  const nowArtist = $(".player-artist");
  const toggleButton = $(".player-play");
  const peek = document.querySelector(".player-peek");
  const energyCache = new Map();
  let energy = null;
  let current = null;
  let lastWidth = 0;
  let dragging = null;
  let glide = false;
  // The Trakks assistant and the song's scene (trakks-scene.js).
  let scene = null;

  // ---- covers: the ones on screen first ----------------------------------
  // Native lazy loading fetches every image within a screen or two of view,
  // which on a phone is the whole mosaic at once, so the covers on screen
  // shared the connection with all the others. Here a cover is fetched when
  // it comes within half a screen of view, the open one at once and first.
  // When nothing on screen is loading any more, the rest follow two at a time
  // while the browser is idle, so scrolling finds them ready (not under
  // Save-Data). Until its cover arrives a tile shows the cover's colour (see
  // render) and the image stays hidden.
  const loadedCovers = new Set();
  let coversLoading = 0;
  let backfilling = false;
  const coverObserver = "IntersectionObserver" in window
    ? new IntersectionObserver((entries) => {
      for (const entry of entries) if (entry.isIntersecting) loadCover(entry.target);
    }, { rootMargin: "50% 0px" })
    : null;
  const whenIdle = (callback) => ("requestIdleCallback" in window ? requestIdleCallback(callback, { timeout: 1000 }) : setTimeout(callback, 50));

  function loadCover(image, priority, onDone) {
    coverObserver?.unobserve(image);
    if (image.getAttribute("src")) return false;
    if (priority) image.fetchPriority = priority;
    if (image.dataset.srcset) image.srcset = image.dataset.srcset;
    coversLoading += 1;
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      coversLoading -= 1;
      loadedCovers.add(image.dataset.src);
      onDone?.();
      if (!coversLoading) backfill();
    };
    image.addEventListener("load", done, { once: true });
    image.addEventListener("error", done, { once: true });
    image.src = image.dataset.src;
    return true;
  }

  function backfill() {
    if (backfilling || navigator.connection?.saveData) return;
    backfilling = true;
    let chains = 2;
    const next = () => whenIdle(() => {
      const image = root.querySelector(".tile:not(.leaving) > img:not([src])");
      if (image && loadCover(image, "low", next)) return;
      chains -= 1;
      if (!chains) backfilling = false;
    });
    next();
    next();
  }

  // Covers of tiles that are new since the last render wait for the observer.
  function watchCovers() {
    for (const image of root.querySelectorAll(".tile:not(.leaving) > img:not([src])")) {
      if (coverObserver) coverObserver.observe(image);
      else loadCover(image);
    }
  }

  // ---- the mosaic --------------------------------------------------------

  function text(tag, className, value) {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = value;
    return element;
  }

  // A cover with WebP renderings (playlist "coverSet") lets the browser take
  // the smallest one that fills the tile at the screen's pixel density. The
  // image covers the tile, so its side is the tile's longer side.
  const coverSize = ({ box }) => `${Math.ceil(Math.max(box.w, box.h))}px`;
  const srcset = (track) => (track.coverSet || []).map(({ url, width }) => `${url} ${width}w`).join(", ");
  // Small pictures (player, back of a cover) use the smallest rendering.
  const smallCover = (track) => track.coverSet?.[0]?.url || track.cover;

  function buildTile(track, open, insets, size) {
    const article = document.createElement("article");
    article.dataset.id = track.id;
    article.style.setProperty("--accent", track.accent);
    const image = document.createElement("img");
    image.alt = "";
    image.decoding = "async";
    image.dataset.src = track.cover;
    if (track.coverSet?.length) {
      image.sizes = size;
      image.dataset.srcset = srcset(track);
    }
    // The open cover is what the page opens on; a cover already fetched (the
    // tile was rebuilt) shows at once from the cache.
    if (open || loadedCovers.has(track.cover)) loadCover(image, open ? "high" : undefined);
    article.append(image);

    if (!open && isNew(track, now)) {
      const badge = text("span", "new", say("Ny", "New"));
      badge.style.cssText = `top:${insets.badgeTop}px;left:${insets.badgeLeft}px`;
      article.append(badge);
    }

    const meta = document.createElement("div");
    meta.className = "meta";
    meta.style.cssText = metaPadding(insets, open);
    // Covers stay on this page: a click plays (see the click handler), and
    // the way to the artist is on the back of the cover.
    const copy = document.createElement("div");
    copy.className = "copy";
    const label = text("span", "artist", track.artist);
    if (open) label.insertAdjacentHTML("afterbegin", '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>');
    copy.append(label, text("span", "title", track.title));
    if (open) {
      // The teaser is the way into the story: the whole line opens it, and
      // "Läs mer..." at its end says there is more.
      if (hasBack(track)) {
        const discover = document.createElement("button");
        discover.type = "button";
        discover.className = "discover";
        const teaser = text("span", "teaser", track.teaser ? `${track.teaser} ` : "");
        teaser.append(text("span", "discover-link", say("Läs mer...", "Read more...")));
        discover.append(teaser);
        copy.append(discover);
      } else if (track.teaser) copy.append(text("span", "teaser", track.teaser));
      const progress = document.createElement("span");
      progress.className = "tile-progress";
      progress.innerHTML = '<span class="tile-elapsed">0:00</span><span class="seek-wrap"><canvas class="wave" aria-hidden="true"></canvas>' +
        '<input class="seek" type="range" min="0" max="0" step="0.1" value="0" disabled></span><span class="tile-length">0:00</span>';
      progress.querySelector(".seek").setAttribute("aria-label", say(`Position i ${track.title}`, `Position in ${track.title}`));
      // The controls, waveform and play button, come first, above the text.
      const controls = document.createElement("div");
      controls.className = "tile-controls";
      controls.append(progress, playButton());
      meta.append(controls, copy);
    } else meta.append(copy, playButton());
    article.append(meta);
    return article;
  }

  function playButton() {
    const play = document.createElement("button");
    play.type = "button";
    play.className = "play";
    return play;
  }

  function render(force = false) {
    const width = root.clientWidth;
    if (!width || (width === lastWidth && !force)) return;
    lastWidth = width;
    const units = unitsFor(width);
    const { height, tiles } = layout(pack(order, units, now, current?.id ?? null), width, units, { openHeight: 0.75 });
    const existing = new Map([...root.children].filter((node) => !node.classList.contains("leaving")).map((node) => [node.dataset.id, node]));
    // After a change of artist, covers that stay glide, the others fade.
    const fade = glide && !reducedMotion.matches;
    glide = false;
    for (const tile of tiles) {
      const { track, open, big } = tile;
      let node = existing.get(track.id);
      existing.delete(track.id);
      // Tiles are kept between renders so they glide to their new places.
      if (!node || node.classList.contains("open") !== open || node.dataset.width !== String(width)) {
        const fresh = buildTile(track, open, tile.insets, coverSize(tile));
        if (node) {
          // Start from the old place, so the new content still glides.
          fresh.style.cssText = node.style.cssText;
          node.replaceWith(fresh);
          fresh.getBoundingClientRect();
        } else {
          root.append(fresh);
          if (fade) fresh.animate([{ opacity: 0, transform: "scale(.94)" }, { opacity: 1, transform: "none" }],
            { duration: 380, delay: 140, easing: "cubic-bezier(.2,.8,.2,1)", fill: "backwards" });
        }
        node = fresh;
      }
      node.dataset.width = String(width);
      node.className = "tile" + (big ? " big" : "") + (open ? " open" : "");
      node.style.cssText = `${tileStyle(tile)};--accent:${track.accent}` + (track.color ? `;background-color:${track.color}` : "");
      node.querySelector(".meta").style.cssText = metaPadding(tile.insets, open);
      const badge = node.querySelector(".new");
      if (badge) badge.style.top = `${Math.max(tile.insets.badgeTop, underBar(tile.box))}px`;
      const image = node.querySelector(":scope > img");
      if (image.dataset.srcset) image.sizes = coverSize(tile);
    }
    for (const node of existing.values()) {
      if (!fade) {
        node.remove();
        continue;
      }
      node.classList.add("leaving");
      node.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(.86) skewX(-4deg)" }],
        { duration: 260, easing: "ease-in", fill: "forwards" }).finished.then(() => node.remove(), () => node.remove());
    }
    root.style.height = `${height}px`;
    watchCovers();
    syncState();
    showProgress();
    if (storyOpen) showStory();
  }

  // How far down a cover the Trakks bar reaches with the page at its top. On a
  // wide screen the bar hangs over the middle of the first row.
  function underBar({ x, y, w }) {
    const { left, right, height } = bar.getBoundingClientRect();
    return x < right && x + w > left ? height - root.offsetTop - y + 8 : 0;
  }

  function openTile() {
    return root.querySelector(".tile.open:not(.leaving)");
  }

  // ---- state and progress ------------------------------------------------

  function syncState() {
    const playing = Boolean(current) && !audio.paused;
    for (const tile of root.querySelectorAll(".tile:not(.leaving)")) {
      const isCurrent = Boolean(current) && tile.dataset.id === current.id;
      const track = tracks.find((item) => item.id === tile.dataset.id);
      const button = tile.querySelector(".play");
      button.innerHTML = isCurrent && playing ? PAUSE_ICON : PLAY_ICON;
      button.setAttribute("aria-label", isCurrent && playing
        ? say(`Pausa ${track.title} med ${track.artist}`, `Pause ${track.title} by ${track.artist}`)
        : say(`Spela ${track.title} med ${track.artist}`, `Play ${track.title} by ${track.artist}`));
      tile.classList.toggle("playing", isCurrent && playing);
    }
    toggleButton.innerHTML = playing ? PAUSE_ICON : PLAY_ICON;
    toggleButton.setAttribute("aria-label", playing ? say("Pausa", "Pause") : say("Spela", "Play"));
  }

  function seeks() {
    return [...document.querySelectorAll(".player-seek, .tile.open .seek, #scene .seek")];
  }

  function progress() {
    return Number.isFinite(audio.duration) && audio.duration > 0 ? audio.currentTime / audio.duration : 0;
  }

  function showProgress() {
    // Until the audio has loaded, the length comes from the playlist.
    const loaded = Number.isFinite(audio.duration) ? audio.duration : 0;
    const duration = loaded || current?.duration || 0;
    const position = dragging ? Number(dragging.value) : audio.currentTime;
    for (const seek of seeks()) {
      seek.max = String(duration);
      seek.disabled = !current || loaded <= 0;
      if (seek !== dragging) seek.value = String(position);
      seek.style.setProperty("--progress", `${duration ? position / duration * 100 : 0}%`);
    }
    for (const element of document.querySelectorAll(".player-elapsed, .tile.open .tile-elapsed")) element.textContent = formatTime(position);
    for (const element of document.querySelectorAll(".player-length, .tile.open .tile-length")) element.textContent = formatTime(duration);
    drawWaves();
  }

  // The track's energy curve ({rate, data: base64 bytes 0–255}), drawn as the
  // seek bars. Without one the plain line stays.
  function loadEnergy(url) {
    if (!energyCache.has(url)) {
      energyCache.set(url, fetch(url)
        .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
        .then((file) => Uint8Array.from(atob(file.data), (char) => char.charCodeAt(0)))
        .catch(() => {
          energyCache.delete(url);
          return null;
        }));
    }
    return energyCache.get(url);
  }

  function showEnergy(track) {
    energy = null;
    drawWaves();
    if (!track.energy) return;
    loadEnergy(track.energy).then((values) => {
      if (!values?.length || current !== track) return;
      energy = values;
      drawWaves();
      scene?.trackChanged();
    });
  }

  function drawWaves() {
    for (const canvas of document.querySelectorAll(".player-wave, .tile.open .wave, #scene .wave")) {
      canvas.parentElement.classList.toggle("has-wave", Boolean(energy));
      if (energy && canvas.clientWidth) drawWave(canvas);
    }
  }

  function drawWave(canvas) {
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    const context = canvas.getContext("2d");
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const bars = Math.max(1, Math.floor((width + WAVE_GAP) / (WAVE_BAR + WAVE_GAP)));
    const played = progress() * bars;
    waveBars(energy, bars).forEach((value, bar) => {
      const barHeight = Math.max(2, value * height);
      context.fillStyle = bar < played ? canvas.dataset.colour || current.accent : "rgba(248, 245, 239, 0.35)";
      context.beginPath();
      context.roundRect(bar * (WAVE_BAR + WAVE_GAP), (height - barHeight) / 2, WAVE_BAR, barHeight, 1);
      context.fill();
    });
  }

  // ---- the player panel steps aside for the open tile ----------------------

  // The bottom of the Trakks bar on screen. While a sheet or the drawer locks
  // the page, the bar is measured where it would be unstuck, so never above 0.
  function barBottom() {
    return Math.max(0, document.querySelector(".bar").getBoundingClientRect().bottom);
  }

  function tuck() {
    const tile = openTile();
    // While the page is still being laid out (in the iOS home-screen app the
    // viewport can briefly measure 0), nothing can be judged: the panel
    // keeps its state instead of flashing up.
    if (!innerHeight || (tile && !tile.getBoundingClientRect().height)) return;
    const bar = barBottom();
    const tucked = Boolean(tile) && !storyOpen && controlsOnScreen(tile.getBoundingClientRect(), bar, innerHeight);
    player.classList.toggle("tucked", tucked);
    player.inert = tucked || Boolean(scene?.isOpen());
  }

  // Brings the open tile into view if it is not already, once it has grown.
  function reveal() {
    const tile = openTile();
    if (!tile) return;
    const bar = barBottom();
    const rect = tile.getBoundingClientRect();
    if (rect.top >= bar && rect.bottom <= innerHeight) return;
    scrollBy({ top: rect.top - bar - 12, behavior: reducedMotion.matches ? "auto" : "smooth" });
  }


  // ---- "Upptäck historien": the cover turns over -------------------------
  // On a wide screen the open cover rotates and its back, in the same slanted
  // shape, carries the story, lyrics, facts and the artist. On a phone the
  // same content slides up from the bottom as a sheet joined to the player
  // panel, like Discover on the artist pages. It follows the playing track.

  const TURN_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const SERVICES = [["spotify", "Spotify"], ["appleMusic", "Apple Music"], ["tidal", "Tidal"], ["soundcloud", "SoundCloud"], ["youtube", "YouTube"], ["musicbrainz", "MusicBrainz"]];
  const wide = matchMedia("(min-width: 900px)");
  const storyPage = document.getElementById("story-page");
  const lyricsCache = new Map();
  let storyOpen = false;
  let storyRequest = 0;

  function loadLyrics(url) {
    if (!url) return Promise.resolve("");
    if (!lyricsCache.has(url)) {
      lyricsCache.set(url, fetch(url)
        .then((response) => (response.ok ? response.text() : ""))
        .then((value) => value.trim())
        .catch(() => {
          lyricsCache.delete(url);
          return "";
        }));
    }
    return lyricsCache.get(url);
  }

  function paragraphs(target, value) {
    target.replaceChildren(...String(value || "").split(/\n\s*\n+/).filter(Boolean).map((block) => text("p", "", block)));
  }

  function releaseDate(value) {
    const [year, month, day] = String(value || "").split("-").map(Number);
    if (!year) return "";
    if (!month) return String(year);
    return new Date(Date.UTC(year, month - 1, day || 1))
      .toLocaleDateString(say("sv-SE", "en-GB"), { timeZone: "UTC", year: "numeric", month: "long", ...(day ? { day: "numeric" } : {}) });
  }

  function section(name, heading) {
    const element = document.createElement("section");
    element.className = "back-section";
    element.dataset.part = name;
    element.append(text("h4", "back-heading", heading));
    return element;
  }

  // A remix and its original lead to each other: only the remix carries the
  // link (remixOf), its original finds it among the page's tracks. A track
  // the page does not have is left out (an artist's own domain only has
  // their tracks).
  const isVersion = (track) => Boolean(track.remixOf) && track.release?.type === "Version";
  const originalOf = (track) => track.remixOf && !isVersion(track) && tracks.find((item) => item.id === track.remixOf);
  const remixesOf = (track) => tracks.filter((item) => item.remixOf === track.id && !isVersion(item));

  // Versions of the same song are equals: each one shows all the others,
  // whichever of them carries the links.
  function versionsOf(track) {
    const ids = new Set([track.id]);
    let before;
    do {
      before = ids.size;
      for (const item of tracks) {
        if (isVersion(item) && (ids.has(item.id) || ids.has(item.remixOf))) ids.add(item.id).add(item.remixOf);
      }
    } while (ids.size > before);
    return tracks.filter((item) => item !== track && ids.has(item.id));
  }

  // Whether a cover can be turned over: there is something to read or
  // another track to go on to.
  function hasBack(track) {
    return Boolean(track.story || track.lyrics || linkedTracks(track).length);
  }

  // The track's original, other versions and remixes, each with what it is to
  // the track. Shown on the back of the cover and in the song's scene.
  function linkedTracks(track) {
    const original = originalOf(track);
    return [
      ...(original ? [{ track: original, label: say("Remix av", "Remix of") }] : []),
      ...versionsOf(track).map((version) => ({ track: version, label: say("Finns också som", "Also as") })),
      ...remixesOf(track).map((remix) => ({ track: remix, label: say("Finns också som remix", "Also as a remix") }))
    ];
  }

  // Plays the other track when chosen, and says whose it is when it is by
  // another artist.
  function remixButton(track, other, label) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "back-remix";
    button.setAttribute("aria-label", `${label}: ${say(`Spela ${other.title}`, `Play ${other.title}`)}`);
    const image = document.createElement("img");
    image.src = smallCover(other);
    image.alt = "";
    const words = document.createElement("span");
    words.append(text("small", "", label), text("b", "", other.title));
    if (other.artistSlug !== track.artistSlug) words.append(text("small", "", other.artist));
    button.append(image, words);
    button.insertAdjacentHTML("beforeend", `<i aria-hidden="true">${PLAY_ICON}</i>`);
    button.addEventListener("click", () => {
      closeStory();
      // On an artist's page, another artist's cover is on that artist's page.
      if (!order.includes(other)) setFilter(other.artistSlug, true);
      start(other, true, true);
    });
    return button;
  }

  function buildStory(track, page) {
    const artist = artists.find((item) => item.slug === track.artistSlug);
    const back = document.createElement("div");
    back.className = "back" + (page ? " back-page" : "");
    back.dataset.track = track.id;
    back.style.setProperty("--accent", track.accent);
    back.style.setProperty("--cover-color", track.color || "#26222d");
    const scroller = document.createElement("div");
    scroller.className = "back-scroll";

    // The turned cover has a button to turn it back. The phone sheet has only
    // a grip line: it closes on a swipe down, a tap on the grip or the backdrop.
    const turn = document.createElement("button");
    turn.type = "button";
    turn.className = page ? "back-grip" : "back-turn";
    turn.setAttribute("aria-label", page ? say("Stäng", "Close") : say("Vänd tillbaka", "Turn back"));
    if (!page) {
      turn.title = say("Vänd tillbaka", "Turn back");
      turn.innerHTML = TURN_ICON;
    }
    turn.addEventListener("click", closeStory);
    // A click anywhere on a turned cover turns it back (scrolling needs no
    // click), so browsing the covers needs no hunt for the button.
    if (!page) {
      back.addEventListener("click", (event) => {
        if (event.target.closest("a, button, input, .back-strip")
          || String(getSelection?.() || "")) return;
        closeStory();
      });
    }

    const head = document.createElement("div");
    head.className = "back-head";
    // The phone sheet slides up over the cover it belongs to, so it shows no thumbnail.
    if (!page) {
      const thumb = document.createElement("img");
      thumb.className = "back-thumb";
      thumb.src = smallCover(track);
      thumb.alt = "";
      head.append(thumb);
    }
    const titles = document.createElement("div");
    const label = text("span", "artist", track.artist);
    label.insertAdjacentHTML("afterbegin", '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>');
    titles.append(label, text("h3", "back-title", track.title));
    head.append(titles);
    scroller.append(head);

    if (track.teaser) scroller.append(text("p", "back-teaser", track.teaser));
    scroller.append(...linkedTracks(track).map((linked) => remixButton(track, linked.track, linked.label)));

    const story = section("story", say("Berättelse", "Story"));
    const storyText = document.createElement("div");
    paragraphs(storyText, track.story);
    story.append(storyText);
    story.hidden = !track.story;
    const lyrics = section("lyrics", say("Text", "Lyrics"));
    const lyricsText = document.createElement("div");
    lyricsText.className = "back-lyrics";
    lyrics.append(lyricsText);
    lyrics.hidden = true;

    const info = section("info", "Info");
    const facts = document.createElement("dl");
    facts.className = "back-facts";
    const release = track.release || {};
    const rows = [
      [say("Släppt", "Released"), [releaseDate(release.date), release.type].filter(Boolean).join(" · ")],
      [say("Bolag", "Label"), release.label], [say("Upphov", "Credits"), track.credits], ["ISRC", release.isrc]
    ].filter(([, value]) => value);
    for (const [term, value] of rows) facts.append(text("dt", "", term), text("dd", "", value));
    const links = document.createElement("div");
    links.className = "back-links";
    for (const [key, name] of SERVICES) {
      if (!track.links?.[key]) continue;
      const link = text("a", "back-link", name);
      link.href = track.links[key];
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      links.append(link);
    }
    info.append(facts, links);
    info.hidden = !rows.length && !links.children.length;

    const card = section("artist", "Artist");
    card.classList.add("back-artist");
    card.append(text("h5", "back-artist-name", track.artist));
    if (artist?.about) card.append(text("p", "back-about", artist.about));
    // Up to ten of the artist's other tracks, scrolled sideways, and at the
    // end "…", which leads to the artist's page.
    const strip = document.createElement("div");
    strip.className = "back-strip";
    for (const other of tracks.filter((item) => item.artistSlug === track.artistSlug && item.id !== track.id).slice(0, 10)) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "back-strip-item";
      button.dataset.id = other.id;
      button.setAttribute("aria-label", say(`Spela ${other.title}`, `Play ${other.title}`));
      const image = document.createElement("img");
      image.src = smallCover(other);
      image.alt = "";
      image.loading = "lazy";
      button.append(image);
      button.insertAdjacentHTML("beforeend", `<span>${PLAY_ICON}</span>`);
      strip.append(button);
    }
    const more = text("a", "back-strip-more", "…");
    more.href = artist?.href || `/${track.artistSlug}/`;
    more.dataset.artist = track.artistSlug;
    more.setAttribute("aria-label", say(`Alla spår av ${track.artist}`, `All tracks by ${track.artist}`));
    strip.append(more);
    card.append(strip);
    scroller.append(story, lyrics, info, card);

    // A cover on the back closes the story and plays its track, as a cover
    // in the mosaic does. "…" closes it and opens the artist's page from the top.
    strip.addEventListener("click", (event) => {
      if (event.target.closest(".back-strip-more")) {
        event.preventDefault();
        closeStory();
        storyClosing.then(() => {
          if (filter === track.artistSlug) scrollTo({ top: 0, behavior: reducedMotion.matches ? "auto" : "smooth" });
          else setFilter(track.artistSlug, true);
        });
        return;
      }
      const id = event.target.closest("[data-id]")?.dataset.id;
      const next = tracks.find((item) => item.id === id);
      if (!next) return;
      closeStory();
      start(next, true, true);
    });

    back.append(turn, scroller);
    const request = ++storyRequest;
    loadLyrics(track.lyrics).then((value) => {
      if (request !== storyRequest || !value) return;
      paragraphs(lyricsText, value);
      lyrics.hidden = false;
    });
    return back;
  }

  function showStory() {
    if (!storyOpen || !current) return;
    const page = !wide.matches;
    const tile = openTile();
    for (const node of root.querySelectorAll(".tile.turned")) {
      if (page || node !== tile || node.dataset.id !== current.id) {
        node.classList.remove("turned");
        node.querySelector(".back")?.remove();
      }
    }
    if (page) {
      // Reopened while it was still sliding away: stop that, so it shows.
      if (!storyPage.hidden) storyPage.getAnimations({ subtree: true }).forEach((animation) => animation.cancel());
      if (storyPage.firstElementChild?.dataset.track !== current.id) storyPage.replaceChildren(buildStory(current, true));
      if (storyPage.hidden) {
        storyPage.hidden = false;
        document.documentElement.classList.add("story-page-open");
        if (!reducedMotion.matches) {
          storyPage.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250 });
          storyPage.firstElementChild.animate([{ transform: "translateY(100%)" }, { transform: "none" }],
            { duration: 320, easing: "cubic-bezier(.22,.61,.36,1)" });
        }
      }
    } else if (tile && tile.dataset.id === current.id && !tile.querySelector(".back")) {
      const turn = () => {
        const back = buildStory(current, false);
        tile.append(back);
        placeTurn(back);
        tile.classList.add("turned");
        storyTrack = current.id;
      };
      if (storyTrack === current.id || reducedMotion.matches) turn();
      else {
        // Another cover was turned: this one unfolds showing its front for
        // a moment, then turns over to its own story.
        clearTimeout(flipTimer);
        flipTimer = setTimeout(() => {
          if (storyOpen && wide.matches && tile.isConnected && tile.classList.contains("open")
            && current?.id === tile.dataset.id && !tile.querySelector(".back")) turnTile(tile, turn);
        }, 1000);
      }
    }
    tuck();
  }
  // The track whose story a turned cover shows, and the pending turn of the
  // next one.
  let storyTrack = null;
  let flipTimer = 0;

  // The back arrow floats level with the first heading (BERÄTTELSE), where
  // that heading is before the text is scrolled.
  function placeTurn(back) {
    const button = back.querySelector(".back-turn");
    const scroller = back.querySelector(".back-scroll");
    const heading = scroller?.querySelector(".back-section:not([hidden]) .back-heading");
    if (!button || !heading) return;
    let top = heading.offsetHeight / 2;
    for (let node = heading; node && node !== scroller; node = node.offsetParent) top += node.offsetTop;
    button.style.top = `${top}px`;
  }

  // The cover rotates edge-on, swaps to its other side, and rotates back.
  function turnTile(tile, swap) {
    if (!tile || reducedMotion.matches) {
      swap();
      return;
    }
    const half = { duration: 170, fill: "forwards" };
    tile.animate([{ transform: "perspective(1400px) rotateY(0deg)" }, { transform: "perspective(1400px) rotateY(90deg)" }], { ...half, easing: "ease-in" })
      .finished.then(() => {
        swap();
        tile.animate([{ transform: "perspective(1400px) rotateY(-90deg)" }, { transform: "perspective(1400px) rotateY(0deg)" }], { ...half, easing: "ease-out" })
          .finished.then((animation) => animation.cancel());
      });
  }

  function openStory() {
    if (storyOpen || !current) return;
    storyOpen = true;
    storyTrack = current.id;
    document.body.classList.add("story-open");
    if (!wide.matches) showStory();
    else turnTile(openTile(), showStory);
  }

  // Settles once the phone sheet has slid away and the page can scroll again.
  let storyClosing = Promise.resolve();

  function closeStory() {
    if (!storyOpen) return;
    storyOpen = false;
    document.body.classList.remove("story-open");
    if (!storyPage.hidden) {
      let done = false;
      const finish = () => {
        // Once only, and not if the story opened again meanwhile.
        if (done || storyOpen) return;
        done = true;
        storyPage.hidden = true;
        storyPage.getAnimations().forEach((animation) => animation.cancel());
        storyPage.replaceChildren();
        document.documentElement.classList.remove("story-page-open");
        tuck();
      };
      if (reducedMotion.matches) finish();
      else {
        // From wherever a swipe left it.
        const from = storyPage.firstElementChild ? getComputedStyle(storyPage.firstElementChild).transform : "none";
        storyPage.firstElementChild?.animate([{ transform: from === "none" ? "none" : from }, { transform: "translateY(100%)" }],
          { duration: 280, easing: "cubic-bezier(.22,.61,.36,1)", fill: "forwards" });
        // The animation's end closes it; the timer does if the page is not
        // being drawn (a background tab), so the page never stays locked.
        storyClosing = Promise.race([
          storyPage.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 280, fill: "forwards" }).finished,
          new Promise((resolve) => setTimeout(resolve, 450))
        ]).then(finish, finish);
      }
    }
    const tile = root.querySelector(".tile.turned");
    turnTile(tile, () => {
      tile?.classList.remove("turned");
      tile?.querySelector(".back")?.remove();
    });
    tuck();
  }

  wide.addEventListener("change", showStory);
  // Swipe the sheet down to close it. From the grip row or the dimmed page
  // above it always works; from the text only once it is scrolled to the top
  // (otherwise the swipe scrolls the text).
  let swipe = null;
  storyPage.addEventListener("touchstart", (event) => {
    const sheet = event.target.closest(".back-page") || (event.target === storyPage ? storyPage.querySelector(".back-page") : null);
    if (!sheet || event.touches.length !== 1) return;
    swipe = { sheet, y: event.touches[0].clientY, x: event.touches[0].clientX, scroller: sheet.querySelector(".back-scroll"),
      free: !event.target.closest(".back-scroll"), active: false };
  }, { passive: true });
  storyPage.addEventListener("touchmove", (event) => {
    if (!swipe) return;
    const dy = event.touches[0].clientY - swipe.y;
    const dx = event.touches[0].clientX - swipe.x;
    if (!swipe.active) {
      if ((!swipe.free && swipe.scroller.scrollTop > 0) || dy < 0 || Math.abs(dx) > Math.abs(dy)) {
        if (Math.abs(dy) > 8 || Math.abs(dx) > 8) swipe = null;
        return;
      }
      if (dy < 8) return;
      swipe.active = true;
      swipe.y = event.touches[0].clientY;
    }
    if (event.cancelable) event.preventDefault();
    swipe.sheet.style.transform = `translateY(${Math.max(0, event.touches[0].clientY - swipe.y)}px)`;
  }, { passive: false });
  const endSwipe = (event) => {
    if (!swipe) return;
    const { sheet, active } = swipe;
    const offset = active && event.changedTouches?.length ? event.changedTouches[0].clientY - swipe.y : 0;
    swipe = null;
    if (!active) return;
    if (offset > 80) {
      closeStory();
      return;
    }
    const from = sheet.style.transform;
    sheet.style.transform = "";
    if (!reducedMotion.matches) sheet.animate([{ transform: from }, { transform: "none" }], { duration: 200, easing: "cubic-bezier(.22,.61,.36,1)" });
  };
  storyPage.addEventListener("touchend", endSwipe);
  storyPage.addEventListener("touchcancel", endSwipe);

  // A tap on the dimmed page above the sheet closes it.
  storyPage.addEventListener("click", (event) => {
    if (event.target === storyPage) closeStory();
  });
  addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || scene?.escape()) return;
    if (!drawer.hidden) closeDrawer();
    else closeStory();
  });
  // Phone: a swipe up on the panel (its seek bar included), or on the
  // sheet's top peeking out from behind it, opens the story; so does a tap
  // on that top.
  let lift = null;
  peek.addEventListener("click", openStory);
  const startLift = (event) => {
    if (wide.matches || storyOpen || event.touches.length !== 1 || !player.classList.contains("has-story")) return;
    lift = { y: event.touches[0].clientY, x: event.touches[0].clientX };
  };
  const moveLift = (event) => {
    if (!lift) return;
    const dy = event.touches[0].clientY - lift.y;
    const dx = event.touches[0].clientX - lift.x;
    if (Math.abs(dx) > Math.abs(dy) || dy > 8) {
      if (Math.abs(dx) > 8 || dy > 8) lift = null;
      return;
    }
    if (event.cancelable) event.preventDefault();
    if (dy < -30) {
      lift = null;
      openStory();
    }
  };
  const endLift = () => { lift = null; };
  for (const node of [player, peek]) {
    node.addEventListener("touchstart", startLift, { passive: true });
    node.addEventListener("touchmove", moveLift, { passive: false });
    node.addEventListener("touchend", endLift);
    node.addEventListener("touchcancel", endLift);
  }

  // Touch on the panel's seek bar is read here, not by the bar itself (it
  // ignores touches, see the CSS), so that a swipe up from it can open the
  // story: a sideways drag seeks, a tap jumps to where it lands, and an
  // upward swipe is left to the panel.
  const panelSeek = $(".player-seek");
  let scrub = null;
  const scrubTo = (x, type) => {
    const box = panelSeek.getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (x - box.left) / box.width));
    panelSeek.value = String(share * Number(panelSeek.max));
    panelSeek.dispatchEvent(new Event(type, { bubbles: true }));
  };
  panelSeek.parentElement.addEventListener("touchstart", (event) => {
    scrub = event.touches.length === 1 && !panelSeek.disabled
      ? { x: event.touches[0].clientX, y: event.touches[0].clientY, seeking: false } : null;
  }, { passive: true });
  panelSeek.parentElement.addEventListener("touchmove", (event) => {
    if (!scrub) return;
    const x = event.touches[0].clientX;
    if (!scrub.seeking) {
      const dx = Math.abs(x - scrub.x);
      const dy = Math.abs(event.touches[0].clientY - scrub.y);
      if (dx < 8 && dy < 8) return;
      if (dy > dx) {
        scrub = null;
        return;
      }
      scrub.seeking = true;
    }
    if (event.cancelable) event.preventDefault();
    scrubTo(x, "input");
  }, { passive: false });
  panelSeek.parentElement.addEventListener("touchend", (event) => {
    if (!scrub) return;
    scrub = null;
    scrubTo(event.changedTouches[0].clientX, "input");
    scrubTo(event.changedTouches[0].clientX, "change");
  });
  panelSeek.parentElement.addEventListener("touchcancel", () => {
    if (scrub?.seeking) panelSeek.dispatchEvent(new Event("change", { bubbles: true }));
    scrub = null;
  });

  $(".player-now").addEventListener("click", (event) => {
    // The panel's title opens and closes the story, like on the artist pages;
    // it never leaves the page.
    event.preventDefault();
    if (!current || !(current.story || current.lyrics)) return;
    if (storyOpen) closeStory();
    else openStory();
  });

  // ---- artists: the drawer and the switch between pages ------------------
  // The drawer hides above the screen, the Trakks bar standing in for its
  // foot. A tap on the bar or a pull down opens it; a swipe up, the grip line, the dimmed page or Escape closes it.
  // Choosing an artist (there, or from any link to an artist's page) changes
  // the mosaic in place and the address with it.

  const bar = document.querySelector(".bar");
  const barGrip = bar.querySelector(".bar-grip");
  const drawer = document.getElementById("artist-drawer");
  const scrim = document.querySelector(".drawer-scrim");
  const drawerList = drawer.querySelector(".drawer-list");
  const homeTitle = document.body.dataset.homeTitle || document.title;
  const ease = "cubic-bezier(.22,.61,.36,1)";
  let pull = null;

  function drawerOffset() {
    const transform = getComputedStyle(drawer).transform;
    return transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
  }

  // Where the drawer rests when closed: its foot exactly over the bar, which
  // sticks to the top of the screen (locking the page unsticks it, so its
  // height is what counts, not where it is).
  const closedOffset = () => Math.min(0, bar.offsetHeight - drawer.offsetHeight);

  // Places the drawer at `offset` (0 is open) and shades its surface and the
  // page behind it to match.
  function placeDrawer(offset, closed) {
    const shown = closed ? Math.max(0, Math.min(1, 1 - offset / closed)) : 1;
    drawer.style.transform = `translateY(${offset}px)`;
    drawer.style.setProperty("--shade", String(shown));
    scrim.style.opacity = String(shown);
  }

  // Brings the drawer out over the bar, still closed, ready to move.
  function takeOut() {
    closeStory();
    drawer.hidden = false;
    scrim.hidden = false;
    document.documentElement.classList.add("drawer-open");
    drawer.classList.add("pulling");
    const closed = closedOffset();
    placeDrawer(closed, closed);
    return closed;
  }

  // Opens or closes the drawer from wherever it is (a pull leaves it partway).
  // Only the latest move may finish, so a close begun while the drawer is
  // still opening is not cut short when the opening ends.
  let drawerMoves = 0;
  function settleDrawer(open) {
    if (drawer.hidden && !open) return;
    const closed = drawer.hidden ? takeOut() : closedOffset();
    const from = drawerOffset();
    const to = open ? 0 : closed;
    const move = ++drawerMoves;
    const finish = () => {
      if (move !== drawerMoves) return;
      drawer.getAnimations().forEach((animation) => animation.cancel());
      scrim.getAnimations().forEach((animation) => animation.cancel());
      if (open) return;
      drawer.hidden = true;
      scrim.hidden = true;
      document.documentElement.classList.remove("drawer-open");
      if (restoreFocus) barGrip.focus({ preventScroll: true });
    };
    const restoreFocus = !open && drawer.contains(document.activeElement);
    barGrip.setAttribute("aria-expanded", String(open));
    drawer.getAnimations().forEach((animation) => animation.cancel());
    scrim.getAnimations().forEach((animation) => animation.cancel());
    // The surface shade follows by its own transition.
    void drawer.offsetWidth;
    drawer.classList.remove("pulling");
    placeDrawer(to, closed);
    if (reducedMotion.matches || Math.abs(to - from) < 1) {
      finish();
      return;
    }
    const duration = open ? 300 : 260;
    const fromShade = closed ? Math.max(0, Math.min(1, 1 - from / closed)) : 1;
    drawer.animate([{ transform: `translateY(${from}px)` }, { transform: `translateY(${to}px)` }], { duration, easing: ease });
    scrim.animate([{ opacity: fromShade }, { opacity: open ? 1 : 0 }], { duration, easing: ease }).finished.then(finish, () => {});
  }

  function openDrawer() {
    if (barGrip.getAttribute("aria-expanded") === "true") return;
    settleDrawer(true);
    const here = drawerList.querySelector("[aria-current]");
    here?.scrollIntoView({ block: "nearest" });
  }

  function closeDrawer() {
    if (drawer.hidden || barGrip.getAttribute("aria-expanded") === "false") return;
    settleDrawer(false);
  }

  bar.addEventListener("click", (event) => {
    if (event.target.closest(".bar-home")) return;
    if (barGrip.getAttribute("aria-expanded") === "true") closeDrawer();
    else openDrawer();
  });
  // The drawer's foot stands in for the bar, so a click there closes it.
  drawer.querySelector(".drawer-foot").addEventListener("click", closeDrawer);
  drawer.querySelector(".drawer-grip").addEventListener("click", closeDrawer);
  scrim.addEventListener("click", closeDrawer);

  // Pull the drawer down from the bar: the foot takes the bar's place and
  // follows the finger.
  bar.addEventListener("touchstart", (event) => {
    if (event.touches.length !== 1 || !drawer.hidden) return;
    pull = { y: event.touches[0].clientY, active: false, closed: 0 };
  }, { passive: true });
  bar.addEventListener("touchmove", (event) => {
    if (!pull) return;
    const dy = event.touches[0].clientY - pull.y;
    if (!pull.active) {
      if (dy < 8) return;
      pull.active = true;
      pull.y = event.touches[0].clientY;
      pull.closed = takeOut();
    }
    if (event.cancelable) event.preventDefault();
    placeDrawer(Math.min(0, pull.closed + event.touches[0].clientY - pull.y), pull.closed);
  }, { passive: false });
  const endPull = () => {
    if (!pull) return;
    const { active, closed } = pull;
    pull = null;
    if (!active) return;
    // Past a third of the way it opens; otherwise it goes back.
    settleDrawer(drawerOffset() > closed * 2 / 3);
  };
  bar.addEventListener("touchend", endPull);
  bar.addEventListener("touchcancel", endPull);

  // Push the drawer back up by its foot, or by the list once it is scrolled
  // to the end.
  let push = null;
  drawer.addEventListener("touchstart", (event) => {
    if (event.touches.length !== 1 || drawer.hidden) return;
    push = { y: event.touches[0].clientY, x: event.touches[0].clientX, active: false, closed: 0,
      foot: Boolean(event.target.closest(".drawer-foot, .drawer-grip")) };
  }, { passive: true });
  drawer.addEventListener("touchmove", (event) => {
    if (!push) return;
    const dy = event.touches[0].clientY - push.y;
    const dx = event.touches[0].clientX - push.x;
    if (!push.active) {
      const atEnd = push.foot || drawerList.scrollTop + drawerList.clientHeight >= drawerList.scrollHeight - 1;
      if (!atEnd || dy > 0 || Math.abs(dx) > Math.abs(dy)) {
        if (Math.abs(dy) > 8 || Math.abs(dx) > 8) push = null;
        return;
      }
      if (dy > -8) return;
      push.active = true;
      push.y = event.touches[0].clientY;
      push.closed = closedOffset();
      drawerMoves += 1;
      drawer.getAnimations().forEach((animation) => animation.cancel());
      scrim.getAnimations().forEach((animation) => animation.cancel());
      drawer.classList.add("pulling");
    }
    if (event.cancelable) event.preventDefault();
    placeDrawer(Math.max(push.closed, Math.min(0, event.touches[0].clientY - push.y)), push.closed);
  }, { passive: false });
  const endPush = () => {
    if (!push) return;
    const { active } = push;
    push = null;
    if (active) settleDrawer(drawerOffset() > -60);
  };
  drawer.addEventListener("touchend", endPush);
  drawer.addEventListener("touchcancel", endPush);

  // An artist's page carries only its own head and track list; those of the
  // other artists are built from the embedded data when they are first shown.
  // On an artist's own domain (data-home on <body>) the site root is that
  // artist's page, not the Trakks homepage.
  const homeArtist = document.body.dataset.home || null;
  const tracksOf = (slug) => tracks.filter((track) => track.artistSlug === slug);
  const tally = (n) => say(`${n} spår`, `${n} ${n === 1 ? "track" : "tracks"}`);

  function ensureHead(artist) {
    if (document.querySelector(`.artist-head[data-artist="${CSS.escape(artist.slug)}"]`)) return;
    const own = tracksOf(artist.slug);
    const head = document.createElement("section");
    head.className = "artist-head";
    head.dataset.artist = artist.slug;
    head.hidden = true;
    head.style.setProperty("--cover-color", own[0]?.color || "#26222d");
    head.append(text("p", "artist-eyebrow", say("Artist på Trakks", "Artist on Trakks")), text("h2", "artist-name", artist.name));
    if (artist.about) head.append(text("p", "artist-about", artist.about));
    head.append(text("p", "artist-stats", tally(own.length) + (own[0] ? ` · ${say("senast", "latest")} ${own[0].title}` : "")));
    root.before(head);
  }

  function ensureCatalog(artist) {
    const catalog = document.querySelector(".catalog");
    const own = tracksOf(artist.slug);
    if (!catalog || !own.length) return;
    // The homepage's HTML lists only the latest few; the rest is added here
    // and shown on the artist's page (see .catalog-rest).
    const fill = (part, from) => {
      const list = part.querySelector("ol");
      own.slice(from).forEach((track, index) => {
        const item = document.createElement("li");
        if (from + index >= HOME_TRACKS) item.className = "catalog-rest";
        const link = text("a", "", track.title);
        link.href = track.page;
        item.append(link);
        list.append(item);
        addShareButton(link);
      });
      if (own.length <= HOME_TRACKS || part.querySelector(".catalog-more")) return;
      const more = text("p", "catalog-more", "");
      const all = text("a", "", say(`Alla ${own.length} spår av ${artist.name}`, `All ${own.length} tracks by ${artist.name}`));
      all.href = artist.href;
      more.append(all);
      part.append(more);
    };
    const listed = catalog.querySelector(`.catalog-artist[data-artist="${CSS.escape(artist.slug)}"]`);
    if (listed) {
      fill(listed, listed.querySelectorAll("li").length);
      return;
    }
    const part = document.createElement("section");
    part.className = "catalog-artist";
    part.dataset.artist = artist.slug;
    const heading = document.createElement("h3");
    const name = text("a", "", artist.name);
    name.href = artist.href;
    heading.append(name);
    part.append(heading, document.createElement("ol"));
    fill(part, 0);
    // Artists keep the page's order: whoever released last first.
    const later = artists.slice(artists.indexOf(artist) + 1)
      .map((other) => catalog.querySelector(`.catalog-artist[data-artist="${CSS.escape(other.slug)}"]`)).find(Boolean);
    catalog.insertBefore(part, later || null);
  }

  // Shows the chosen artist (or all) in the bar, the head and the lists.
  function showFilter() {
    const artist = artists.find((item) => item.slug === filter);
    if (artist) {
      ensureHead(artist);
      ensureCatalog(artist);
    } else {
      artists.forEach(ensureCatalog);
    }
    document.body.dataset.artist = filter || "";
    // On an artist's own domain its page title is just its name.
    document.title = artist ? (artist.slug === homeArtist ? artist.name : `${artist.name} – Trakks`) : homeTitle;
    for (const count of document.querySelectorAll(".bar-count")) count.hidden = Boolean(artist);
    for (const name of document.querySelectorAll(".bar-artist")) {
      name.hidden = !artist;
      name.textContent = artist?.name || "";
    }
    for (const head of document.querySelectorAll(".artist-head")) {
      const show = head.dataset.artist === filter;
      if (show && head.hidden && !reducedMotion.matches) {
        head.hidden = false;
        head.animate([{ opacity: 0, transform: "translateY(-12px)" }, { opacity: 1, transform: "none" }], { duration: 360, easing: ease });
      }
      head.hidden = !show;
    }
    for (const row of drawerList.querySelectorAll(".drawer-row")) {
      if ((row.dataset.artist || null) === filter) row.setAttribute("aria-current", "page");
      else row.removeAttribute("aria-current");
    }
    for (const item of document.querySelectorAll(".artists li")) item.hidden = (item.dataset.artist || null) === filter;
    const places = document.querySelector(".artist-links");
    if (places) {
      places.hidden = !artist?.links?.length;
      places.querySelector("ul").replaceChildren(...(artist?.links || []).map(({ label, url }) => {
        const item = document.createElement("li");
        const link = text("a", "", label);
        link.href = url;
        link.rel = "noopener";
        item.append(link);
        return item;
      }));
    }
    const heading = document.getElementById("artists-heading");
    if (heading) heading.textContent = artist
      ? say("Fler artister på Trakks", "More artists from the label on Trakks") : say("Artister", "Artists");
    for (const part of document.querySelectorAll(".catalog-artist")) part.hidden = Boolean(artist) && part.dataset.artist !== filter;
    const catalogHeading = document.getElementById("catalog-heading");
    if (catalogHeading) catalogHeading.textContent = artist
      ? say("Spår med länkar till låtarnas egna sidor", "Tracks, with links to each track's own page")
      : say("Senaste spåren, med länkar till låtarnas egna sidor", "Latest tracks, with links to each track's own page");
  }

  function setFilter(slug, remember) {
    closeDrawer();
    // Choosing the page already shown takes it back to its start.
    if (slug === filter) {
      if (remember) scrollTo({ top: 0, behavior: reducedMotion.matches ? "auto" : "smooth" });
      return;
    }
    closeStory();
    filter = slug;
    order = orderFor(slug);
    if (remember) history.pushState({ artist: slug }, "", slug && slug !== homeArtist ? `/${slug}/` : "/");
    showFilter();
    scrollTo({ top: 0 });
    glide = true;
    // The playing track goes on. Otherwise the page opens on its first cover.
    if (current && (order.includes(current) || !audio.paused)) render(true);
    else start(order[0], false);
    tuck();
  }

  // The artist a path on this site points to: null for the homepage,
  // undefined for anything else.
  function artistAt(path) {
    if (path === "/" || path === "/index.html") return homeArtist;
    const slug = /^\/([a-z0-9]+(?:-[a-z0-9]+)*)\/(?:index\.html)?$/.exec(path)?.[1];
    return artists.some((artist) => artist.slug === slug) ? slug : undefined;
  }

  document.addEventListener("click", (event) => {
    const link = event.target.closest("a[href]");
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.target) return;
    const url = new URL(link.href);
    // An artist with a domain of its own (The Energy Hour) is linked there,
    // but on Trakks it is shown in place like every other artist: in the
    // home-screen app a link to another domain opens in a separate browser.
    const own = artists.find((artist) => artist.href && new URL(artist.href, location.href).href === url.href);
    if (own && url.origin !== location.origin) {
      event.preventDefault();
      setFilter(own.slug, true);
      return;
    }
    if (url.origin !== location.origin || url.search || url.hash) return;
    const slug = artistAt(url.pathname);
    if (slug === undefined) return;
    event.preventDefault();
    setFilter(slug, true);
  });
  addEventListener("popstate", () => {
    const slug = artistAt(location.pathname);
    setFilter(slug === undefined ? null : slug, false);
  });

  // ---- playback ----------------------------------------------------------

  // On a phone the page first scrolls the chosen cover, as it is in the
  // mosaic, up to just under the bar; only then does it unfold (and the page
  // follows it if it moves). Resolves once it is there.
  let settling = 0;
  function scrollToUnfold(track) {
    // A closing sheet still locks the page; scroll once it has gone.
    return storyClosing.then(() => scrollIntoPlace(track));
  }

  function scrollIntoPlace(track) {
    if (wide.matches || reducedMotion.matches) return Promise.resolve();
    const node = root.querySelector(`.tile[data-id="${CSS.escape(track.id)}"]:not(.leaving)`);
    if (!node) return Promise.resolve();
    const most = document.documentElement.scrollHeight - innerHeight - scrollY;
    const top = Math.max(-scrollY, Math.min(most, node.getBoundingClientRect().top - barBottom() - 12));
    const run = ++settling;
    if (Math.abs(top) < 4) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        removeEventListener("scrollend", done);
        clearTimeout(timer);
        if (run === settling) resolve();
      };
      const timer = setTimeout(done, 700);
      addEventListener("scrollend", done);
      scrollBy({ top, behavior: "smooth" });
    });
  }

  // If the unfolding cover moves to another row, the page scrolls along with
  // it frame by frame, so it grows where it is on screen.
  function follow() {
    const tile = openTile();
    if (!tile || wide.matches || reducedMotion.matches) return;
    let last = tile.getBoundingClientRect().top + scrollY;
    const until = performance.now() + 520;
    const stop = () => { cancelAnimationFrame(frame); removeEventListener("touchstart", stop); removeEventListener("wheel", stop); };
    let frame = 0;
    const step = (time) => {
      if (openTile() !== tile) return stop();
      // Move the page by however far the cover has moved since the last frame.
      const here = tile.getBoundingClientRect().top + scrollY;
      if (here !== last) scrollBy(0, here - last);
      last = here;
      if (time < until) frame = requestAnimationFrame(step);
      else stop();
    };
    addEventListener("touchstart", stop, { passive: true });
    addEventListener("wheel", stop, { passive: true });
    frame = requestAnimationFrame(step);
  }

  // Selects a track: it unfolds, and the panel shows it. `play` starts it.
  // `scrollFirst` brings the cover to its place before it unfolds.
  function start(track, play = true, scrollFirst = false) {
    current = track;
    startListenSession(track.id);
    audio.src = track.audio;
    if (scrollFirst) {
      // The music starts at once; the cover unfolds when it is in place.
      if (play) audio.play().catch(() => syncState());
      scrollToUnfold(track).then(() => {
        if (current !== track) return;
        show(track);
        follow();
        setTimeout(() => { reveal(); tuck(); }, 460);
      });
      return;
    }
    show(track);
    if (!play) {
      tuck();
      return;
    }
    audio.play().catch(() => syncState());
    setTimeout(() => { reveal(); tuck(); }, reducedMotion.matches ? 0 : 460);
  }

  // Shows the selected track: its cover unfolds and the panel takes it.
  function show(track) {
    nowCover.src = smallCover(track);
    nowLink.href = track.href;
    nowTitle.textContent = track.title;
    nowArtist.textContent = track.artist;
    player.style.setProperty("--accent", track.accent);
    for (const node of [player, peek]) {
      if (track.color) node.style.setProperty("--cover-color", track.color);
      else node.style.removeProperty("--cover-color");
    }
    player.classList.toggle("has-story", hasBack(track));
    player.hidden = false;
    document.body.classList.add("has-player");
    render(true);
    showEnergy(track);
    scene?.trackChanged();
    if ("mediaSession" in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title, artist: track.artist, artwork: [{ src: track.cover, sizes: "500x500", type: "image/jpeg" }]
      });
    }
  }

  function toggle(track) {
    if (current && track.id === current.id) {
      if (audio.paused) audio.play().catch(() => syncState());
      else audio.pause();
    } else {
      start(track);
    }
  }

  // Skipping follows the order of the covers in the mosaic.
  const neighbour = (offset) => order[order.findIndex((track) => track.id === current?.id) + offset];
  function step(offset) {
    const next = neighbour(offset);
    if (next) start(next);
    return Boolean(next);
  }

  // Back to the start of the track, or to the one before if it has only just
  // started.
  function previous() {
    if (audio.currentTime > 3 || !step(-1)) audio.currentTime = 0;
  }

  // A first click on a cover plays it and unfolds it; a second click on the
  // unfolded cover turns it over to its story. While a story is showing, a
  // click on another cover plays that one and shows its story instead.
  // The cover the page opens on is unfolded before it has played; it too
  // plays on the first click.
  let begun = null;
  // (The assistant starts and stops the audio at once, which begins nothing.)
  audio.addEventListener("play", () => { if (!audio.paused) begun = current?.id ?? null; });
  root.addEventListener("click", (event) => {
    if (event.target.closest(".discover")) {
      openStory();
      return;
    }
    const button = event.target.closest(".play");
    const tile = event.target.closest(".tile");
    const track = tile && tracks.find((item) => item.id === tile.dataset.id);
    if (!track) return;
    if (button) {
      if (current && track.id === current.id) toggle(track);
      else start(track, true, true);
      return;
    }
    if (event.target.closest(".back, a, button, input") || String(getSelection?.() || "")) return;
    if (current && track.id === current.id) {
      if (begun !== track.id) toggle(track);
      else if (!storyOpen && hasBack(track)) openStory();
      return;
    }
    start(track, true, true);
  });
  toggleButton.addEventListener("click", () => current && toggle(current));
  $(".player-prev").addEventListener("click", previous);
  $(".player-next").addEventListener("click", () => step(1));
  // The seek bars (the panel's, the open tile's and the scene's) share one handler.
  document.addEventListener("input", (event) => {
    if (!event.target.matches(".player-seek, .tile .seek, #scene .seek")) return;
    dragging = event.target;
    showProgress();
  });
  document.addEventListener("change", (event) => {
    if (!event.target.matches(".player-seek, .tile .seek, #scene .seek")) return;
    if (Number.isFinite(audio.duration)) audio.currentTime = Number(event.target.value);
    dragging = null;
    showProgress();
  });
  for (const type of ["timeupdate", "durationchange", "loadedmetadata", "seeked"]) audio.addEventListener(type, showProgress);
  audio.addEventListener("play", syncState);
  // When a track starts to sound, a band of light sweeps across its cover,
  // once the cover has unfolded (which may wait for the page to scroll it
  // into place). Once per track, not on every resume.
  let shone = null;
  audio.addEventListener("playing", () => {
    if (!current || shone === current.id || reducedMotion.matches) return;
    const id = shone = current.id;
    const started = performance.now();
    const sweep = () => {
      if (current?.id !== id) return;
      const tile = openTile();
      // Wait for this track's cover to be the open one and done growing.
      if (!tile || tile.dataset.id !== id || tile.getAnimations().some((animation) => animation.playState === "running")) {
        if (performance.now() - started < 4000) setTimeout(sweep, 120);
        return;
      }
      const shine = document.createElement("span");
      shine.className = "shine";
      shine.setAttribute("aria-hidden", "true");
      tile.querySelector(":scope > img")?.after(shine);
      shine.animate([{ transform: "translateX(-100%) skewX(-18deg)" }, { transform: "translateX(260%) skewX(-18deg)" }],
        { duration: 1100, easing: "cubic-bezier(.4,0,.2,1)" }).finished.then(() => shine.remove(), () => shine.remove());
    };
    setTimeout(sweep, 450);
  });
  audio.addEventListener("pause", syncState);
  audio.addEventListener("ended", () => {
    if (!step(1)) syncState();
  });
  if ("mediaSession" in navigator) lockScreenControls(navigator.mediaSession, audio, { previous, next: () => step(1) });
  resumeStalled(audio, document, { onFail: syncState });

  let frame = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => { render(); tuck(); });
  }).observe(root);
  addEventListener("scroll", tuck, { passive: true });
  // The panel starts tucked away: the open cover shows the same controls, so
  // it only comes up if they are off screen (see tuck), and does not flash
  // up first.
  player.classList.add("tucked");
  player.inert = true;
  // The page opens with the first cover unfolded and ready to play, so its
  // text and controls show what the page can do.
  const linkedId = new URLSearchParams(location.search).get("track");
  const linkedTrack = order.find(track => track.id === linkedId);
  start(linkedTrack || order[0], false);
  if (linkedTrack) requestAnimationFrame(reveal);
  scene = startScene({
    audio, say, icons: { play: PLAY_ICON, pause: PAUSE_ICON },
    getTrack: () => current, getEnergy: () => energy, getCover: smallCover,
    getLyrics: (track) => loadLyrics(track.lyrics),
    toggle: () => current && toggle(current), previous, skip: step, neighbour, linkedTracks, choose: start, onPlayFail: syncState,
    onChange: () => { tuck(); showProgress(); }
  });
}

// How many of each artist's tracks the homepage's index lists (the same
// number as in trakks-directory-page.js).
const HOME_TRACKS = 5;

// The track index ("Spår med länkar till låtarnas egna sidor") gets a share
// button after each track's link. It is added here rather than in the
// static HTML, so the index stays a plain list without JavaScript and for
// search engines.
let addShareButton = () => {}; // set once the page has its track index
function enhanceCatalog() {
  const links = document.querySelectorAll(".catalog li > a[href]");
  if (!links.length) return;
  const mode = shareMode({
    coarsePointer: matchMedia("(pointer: coarse)").matches,
    canShare: typeof navigator.share === "function"
  });
  const notice = document.createElement("div");
  notice.className = "share-notice";
  notice.setAttribute("role", "status");
  notice.setAttribute("aria-live", "polite");
  document.body.append(notice);
  let hideTimer = 0;
  const notify = (text, linkUrl) => {
    notice.textContent = text;
    if (linkUrl) {
      const shown = document.createElement("span");
      shown.className = "share-notice-url";
      shown.textContent = linkUrl;
      notice.append(shown);
    }
    notice.classList.add("is-shown");
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => notice.classList.remove("is-shown"), linkUrl ? 6000 : 2500);
  };
  const copy = async (url) => {
    try {
      await navigator.clipboard.writeText(url);
      return true;
    } catch {
      // Older browsers, or a denied clipboard: the selection route.
      const field = Object.assign(document.createElement("textarea"), { value: url, readOnly: true });
      field.style.cssText = "position:fixed;top:0;left:0;opacity:0";
      document.body.append(field);
      field.select();
      let copied = false;
      try { copied = document.execCommand("copy"); } catch { copied = false; }
      field.remove();
      return copied;
    }
  };
  addShareButton = (link) => {
    const title = link.textContent.trim();
    const button = document.createElement("button");
    button.type = "button";
    button.className = "share-track";
    button.innerHTML = SHARE_ICON;
    button.setAttribute("aria-label", mode === "share"
      ? say(`Dela ${title}`, `Share ${title}`)
      : say(`Kopiera länk till ${title}`, `Copy link to ${title}`));
    button.title = mode === "share" ? say("Dela", "Share") : say("Kopiera länk", "Copy link");
    button.addEventListener("click", async () => {
      const url = link.href;
      if (mode === "share") {
        try {
          await navigator.share({ title, url });
          return;
        } catch (error) {
          if (error?.name === "AbortError") return;
          // Share sheet unavailable after all: copy instead.
        }
      }
      if (await copy(url)) notify(say("Länken är kopierad", "Link copied"));
      else notify(say("Kunde inte kopiera länken:", "Couldn't copy the link:"), url);
    });
    link.after(button);
  };
  links.forEach(addShareButton);
}

if (typeof document !== "undefined") {
  boot();
  enhanceCatalog();
}
