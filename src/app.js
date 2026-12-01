/**
 * @typedef {Object} TrackLinks
 * @property {string} soundcloud
 * @property {string} youtube
 * @property {string} spotify
 * @property {string} appleMusic
 * @property {string} tidal
 */

/**
 * Presentation model for one track.
 * @typedef {Object} Track
 * @property {string} title
 * @property {string} id
 * @property {string} slug Matches the track's /tracks/<slug>/ URL
 * @property {string} cover
 * @property {string} thumbnail
 * @property {string} teaser
 * @property {string} story
 * @property {string} lyrics Pointer to a plain-text lyrics file
 * @property {string} credits Verified writing credit shown under Info
 * @property {string} audio Self-hosted audio URL; empty when the track has no file
 * @property {number} duration Audio length in seconds (0 when unknown)
 * @property {boolean} featured
 * @property {TrackLinks} links
 */

import { loadTrackStats, startListenSession, statsEnabled, trackListening } from "./listening-stats.js";
import { isNew, pack, layout, unitsFor, tileStyle, controlsOnScreen } from "./mosaic.js";

// playlist.json and lyrics live in the media bucket, not the site's own
// origin: publishing a track writes there directly (see media-job/), so
// the player fetches it fresh on every load instead of needing a site
// rebuild. Requires the bucket's CORS rule (see deploy/infra/media.tf).
// Overridable via VITE_MEDIA_BASE_URL so `npm run dev` can point at the
// local RustFS bucket admin/scripts/serve-local.js writes to, instead of
// always reading the real production data - same pattern as
// MEDIA_JOB_PUBLIC_BASE_URL (media-job) and PLAYLIST_DATA_BASE_URL
// (scripts/fetch-playlist-data.js). Never set in production.
// The artist's media origin, artist name and accent come from the page head,
// which the build writes from artists/<slug>/artist.json (see
// scripts/generate-seo-content.js, renderArtistHead).
const mediaLink = document.querySelector("link[data-media-base]");
const MEDIA_BASE = import.meta.env.VITE_MEDIA_BASE_URL
  || (mediaLink?.getAttribute("href") || "").replace(/\/+$/, "");
const PLAYLIST_PATH = mediaLink?.dataset.playlistPath || "playlist.json";
const ARTIST_NAME = document.querySelector('meta[name="apple-mobile-web-app-title"]')?.content || document.title;
const ACCENT = () => getComputedStyle(document.querySelector("#teh-design") || document.documentElement).getPropertyValue("--accent").trim() || "#f8f5ef";

/** @type {Track[]} */
const fallbackPlaylist = [
  {
    title: "Track 1",
    id: "2304212519",
    cover: "",
    thumbnail: "",
    teaser: "",
    story: "",
    lyrics: "",
    credits: "",
    audio: "",
    duration: 0,
    featured: false,
    links: { soundcloud: "", spotify: "", appleMusic: "", tidal: "" }
  }
];

// Every track plays through one shared <audio> element. play() is called
// synchronously in the click handler, which is what iOS needs.
const audio = new Audio();
// The selected track (feature slot and footer) is buffered ahead, so the first
// tap on it starts without waiting for the network.
audio.preload = "auto";
// Registered before the player's own "ended" handler, which moves on to the next track.
trackListening(audio);

// Inline SVG instead of the ▶/Ⅱ text glyphs, which render differently (and
// sometimes as emoji) across platforms. Sized by the button's font-size.
const PLAY_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.6v12.8a1 1 0 0 0 1.53.85l10-6.4a1 1 0 0 0 0-1.7l-10-6.4A1 1 0 0 0 8 5.6z"/></svg>';
const PAUSE_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.2"/><rect x="14" y="5" width="4" height="14" rx="1.2"/></svg>';
function setPlayIcon(element, playing) {
  if (!element) return;
  const icon = playing ? "pause" : "play";
  if (element.dataset.icon === icon) return;
  element.dataset.icon = icon;
  element.innerHTML = playing ? PAUSE_ICON : PLAY_ICON;
}

const featureAudio = document.createElement("div");
featureAudio.className = "feature-audio";
featureAudio.innerHTML = `
  <img class="feature-audio-art" alt="">
  <div class="feature-audio-controls">
    <button class="feature-audio-toggle cursor-interaction" type="button" aria-label="Play"><span aria-hidden="true">${PLAY_ICON}</span></button>
    <span class="feature-seek-wrap"><canvas class="feature-wave" aria-hidden="true"></canvas><input class="feature-audio-seek" type="range" min="0" max="0" step="0.1" value="0" aria-label="Seek"></span>
    <span class="feature-audio-time" aria-hidden="true">0:00 / 0:00</span>
  </div>`;
const featureAudioArt = featureAudio.querySelector(".feature-audio-art");
const featureAudioToggle = featureAudio.querySelector(".feature-audio-toggle");
const featureAudioSeek = featureAudio.querySelector(".feature-audio-seek");
const featureAudioTime = featureAudio.querySelector(".feature-audio-time");
// Narrow layout: the cover has no player controls; progress and seeking live
// in a thin bar on the player footer's top edge instead.
const playerSeek = document.querySelector("#teh-player-seek");
// The open mosaic tile (see renderMosaic) carries a seek bar of its own.
const seekInputs = () => [featureAudioSeek, playerSeek, document.querySelector("#teh-mosaic .tile.open .tile-seek")].filter(Boolean);
let seekingInput = null;
// On iPhone a seek before the selected track's first play() is lost and can
// leave the audio element in a broken state, even when Safari has already
// loaded its metadata. So the footer seek bar (the one used on phones) stays
// disabled until the selected track has started playing; the cover's seek
// bar (wide layout) only waits for the metadata.
let hasStartedTrack = false;
const playerElapsed = document.querySelector("#teh-player-elapsed");
const playerLength = document.querySelector("#teh-player-length");

const root = document.querySelector("#teh-design");
const trackList = document.querySelector("#teh-tracks");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const wide = window.matchMedia("(min-width: 900px)");
const easing = "cubic-bezier(.22,.61,.36,1)";

let playlist = fallbackPlaylist;
let currentTrackIndex = -1;
let isPlaying = false;
let isAdvancingAfterFinish = false;
let hasPlayed = false;
let playPending = false;
// The waveform canvases: the compact player panel's and the desktop cover
// player's. Only the one in the current layout has a size and gets drawn.
const waveCanvases = () => [document.querySelector("#teh-player-wave"), featureAudio.querySelector(".feature-wave"),
  document.querySelector("#teh-mosaic .tile.open .tile-wave")].filter(Boolean);
const energyCache = new Map();
let currentEnergy = null;
let sheetSlide = null;
let sheetClosing = false;
let sheetTrackId = null;
let sheetResize = null;
const lyricsCache = new Map();

const sheet = document.querySelector("#teh-song");
const full = document.querySelector("#teh-full");
const sheetBackdrop = document.querySelector("#teh-sheet-backdrop");

function normalizePlaylist(items) {
  if (!Array.isArray(items)) return [];
  return items.map((item) => ({
    title: typeof item.title === "string" ? item.title : "",
    id: String(item.id || "").trim(),
    slug: typeof item.slug === "string" ? item.slug : "",
    cover: typeof item.cover === "string" ? item.cover : "",
    thumbnail: typeof item.thumbnail === "string" ? item.thumbnail : "",
    teaser: typeof item.teaser === "string" ? item.teaser : "",
    story: typeof item.story === "string" ? item.story : "",
    lyrics: typeof item.lyrics === "string" ? item.lyrics : "",
    credits: typeof item.credits === "string" ? item.credits : "",
    audio: typeof item.audio === "string" ? item.audio : "",
    energy: typeof item.energy === "string" ? item.energy : "",
    color: typeof item.color === "string" && /^#[0-9a-f]{6}$/.test(item.color) ? item.color : "",
    duration: typeof item.duration === "number" ? item.duration : 0,
    release: item.release && typeof item.release === "object" ? item.release : null,
    featured: item.featured === true,
    links: {
      soundcloud: typeof item.links?.soundcloud === "string" ? item.links.soundcloud : "",
      spotify: typeof item.links?.spotify === "string" ? item.links.spotify : "",
      appleMusic: typeof item.links?.appleMusic === "string" ? item.links.appleMusic : "",
      tidal: typeof item.links?.tidal === "string" ? item.links.tidal : "",
      youtube: typeof item.links?.youtube === "string" ? item.links.youtube : "",
      musicbrainz: typeof item.links?.musicbrainz === "string" ? item.links.musicbrainz : ""
    }
  })).filter((item) => item.title && item.id);
}

function getCurrentTrack() {
  return playlist[currentTrackIndex] || null;
}

async function loadLyrics(track) {
  if (!track?.lyrics) return "";
  if (lyricsCache.has(track.lyrics)) return lyricsCache.get(track.lyrics);

  try {
    const response = await fetch(track.lyrics, { cache: "no-cache" });
    if (!response.ok) throw new Error(`Lyrics request failed with ${response.status}`);
    const lyrics = (await response.text()).trim();
    lyricsCache.set(track.lyrics, lyrics);
    return lyrics;
  } catch (error) {
    console.warn(`Unable to load lyrics for ${track.title}.`, error);
    return "";
  }
}

function mountFeatureAudio(track) {
  const slot = document.querySelector("#teh-feature-player-slot");
  if (!slot) return;
  featureAudioArt.src = track.cover || track.thumbnail || "";
  featureAudioArt.alt = track.title + " cover";
  if (!slot.contains(featureAudio)) slot.replaceChildren(featureAudio);
  slot.setAttribute("aria-label", "Player: " + track.title);
  updateAudioProgress();
}

function usesAudio(track = getCurrentTrack()) {
  return Boolean(track?.audio);
}

function formatTime(seconds) {
  const total = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function audioDuration() {
  return Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (getCurrentTrack()?.duration || 0);
}

function updateAudioProgress() {
  const length = audioDuration();
  const position = seekingInput ? Number(seekingInput.value) : (audio.currentTime || 0);
  const canSeek = usesAudio() && audio.readyState >= HTMLMediaElement.HAVE_METADATA;
  for (const input of seekInputs()) {
    input.disabled = !canSeek || (input !== featureAudioSeek && !hasStartedTrack);
    input.max = String(length);
    if (input !== seekingInput) input.value = String(position);
    input.style.setProperty("--progress", length ? `${(position / length) * 100}%` : "0%");
  }
  drawWave(length ? position / length : 0);
  featureAudioTime.textContent = `${formatTime(position)} / ${formatTime(length)}`;
  playerElapsed.textContent = formatTime(position);
  playerLength.textContent = formatTime(length);
  const tileTimes = document.querySelector("#teh-mosaic .tile.open .tile-progress");
  if (tileTimes) {
    tileTimes.querySelector(".tile-elapsed").textContent = formatTime(position);
    tileTimes.querySelector(".tile-length").textContent = formatTime(length);
  }
  if ("mediaSession" in navigator && length && navigator.mediaSession.setPositionState) {
    try {
      navigator.mediaSession.setPositionState({ duration: length, position: Math.min(audio.currentTime || 0, length), playbackRate: audio.playbackRate || 1 });
    } catch {}
  }
}

function playAudio() {
  if (!usesAudio()) {
    console.warn("This track has no audio file.");
    return;
  }
  playPending = true;
  hasPlayed = true;
  updatePlayerUi();
  audio.play().catch((error) => {
    if (error?.name !== "AbortError") console.warn("Audio playback did not start.", error);
    // A rejected play() (for example interrupted by a seek) does not always
    // mean the audio is stopped, so ask the element.
    playPending = false;
    isPlaying = !audio.paused;
    updatePlayerUi();
  });
}

function setMediaSession(track) {
  if (!("mediaSession" in navigator)) return;
  const art = track.cover || track.thumbnail;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    artist: ARTIST_NAME,
    artwork: art ? [{ src: new URL(art, location.href).href, sizes: "512x512" }] : []
  });
}

function paragraphs(target, text) {
  if (!target) return;
  target.replaceChildren(...String(text || "").split(/\n\n+/).filter(Boolean).map((block) => {
    const paragraph = document.createElement("p");
    paragraph.textContent = block;
    return paragraph;
  }));
}

function handleTrackFinished() {
  if (isAdvancingAfterFinish) return;
  isAdvancingAfterFinish = true;
  showForwardTrack(true);
}

function showTrack(index, shouldPlay = false) {
  if (!playlist.length || index < 0 || index >= playlist.length) return;
  currentTrackIndex = index;
  isAdvancingAfterFinish = false;
  const track = getCurrentTrack();
  isPlaying = false;
  playPending = false;
  if (usesAudio(track)) {
    const source = new URL(track.audio, location.href).href;
    if (audio.src !== source) {
      audio.src = source;
      hasStartedTrack = false;
      audio.currentTime = 0;
      startListenSession(track.id);
    }
  } else {
    startListenSession("");
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  }
  mountFeatureAudio(track);
  // The panel's glow (see #teh-player in styles.css) takes the cover's colour.
  // Set on the whole design so both the compact player panel and the desktop
  // page background can use it (see --cover-color in styles.css).
  if (track.color) document.querySelector("#teh-design").style.setProperty("--cover-color", track.color);
  else document.querySelector("#teh-design").style.removeProperty("--cover-color");
  showEnergy(track);
  updateAudioProgress();
  setMediaSession(track);
  if (shouldPlay) playAudio();
  else updatePlayerUi();
}

function showPreviousTrack(shouldPlay = isPlaying) {
  if (currentTrackIndex <= 0) return;
  showTrack(currentTrackIndex - 1, shouldPlay);
}

function showForwardTrack(shouldPlay = isPlaying) {
  if (currentTrackIndex >= playlist.length - 1) {
    isPlaying = false;
    updatePlayerUi();
    return;
  }
  showTrack(currentTrackIndex + 1, shouldPlay);
}

function showTrackById(trackId, shouldPlay = true) {
  const index = playlist.findIndex((track) => track.id === trackId);
  if (index < 0) return false;
  if (index === currentTrackIndex && shouldPlay) {
    toggleCurrentTrack();
  } else {
    showTrack(index, shouldPlay);
  }
  return true;
}

// The track's energy curve (media-job's "energy" file: {rate, data: base64
// bytes 0-255}), drawn as the panel's seek bar. Without one - not yet
// derived, or the fetch failed - the plain line stays.

function loadEnergy(url) {
  if (!energyCache.has(url)) {
    energyCache.set(url, fetch(url)
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
      .then((file) => Uint8Array.from(atob(file.data), (char) => char.charCodeAt(0)))
      .catch((error) => {
        console.warn("Energy curve could not be loaded.", error);
        energyCache.delete(url);
        return null;
      }));
  }
  return energyCache.get(url);
}

function showEnergy(track) {
  currentEnergy = null;
  for (const canvas of waveCanvases()) canvas.parentElement.classList.remove("has-wave");
  if (!track?.energy) return;
  const url = track.energy;
  loadEnergy(url).then((values) => {
    if (!values?.length || getCurrentTrack()?.energy !== url) return;
    currentEnergy = values;
    for (const canvas of waveCanvases()) canvas.parentElement.classList.add("has-wave");
    updateAudioProgress();
  });
}

const WAVE_BAR = 3;
const WAVE_GAP = 2;

function drawWave(progress) {
  if (!currentEnergy) return;
  for (const canvas of waveCanvases()) if (canvas.clientWidth) drawWaveOn(canvas, progress);
}

function drawWaveOn(canvas, progress) {
  const accent = ACCENT();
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
  const perBar = currentEnergy.length / bars;
  const played = progress * bars;
  for (let bar = 0; bar < bars; bar += 1) {
    // The mean over each bar's stretch of the track: the loudest moment
    // would put nearly every bar at full height.
    let sum = 0;
    const start = Math.floor(bar * perBar);
    const end = Math.max(start + 1, Math.min(currentEnergy.length, Math.ceil((bar + 1) * perBar)));
    for (let i = start; i < end; i += 1) sum += currentEnergy[i];
    const barHeight = Math.max(2, (sum / (end - start) / 255) * height);
    context.fillStyle = bar < played ? accent : "rgba(248, 245, 239, 0.35)";
    context.beginPath();
    context.roundRect(bar * (WAVE_BAR + WAVE_GAP), (height - barHeight) / 2, WAVE_BAR, barHeight, 1);
    context.fill();
  }
}

const waveResize = "ResizeObserver" in window ? new ResizeObserver(() => updateAudioProgress()) : null;
for (const canvas of waveCanvases()) waveResize?.observe(canvas);

function toggleCurrentTrack() {
  if (!getCurrentTrack()) return;
  // The element, not isPlaying, decides, so a stale state can never leave
  // playback impossible to stop.
  if (!audio.paused) audio.pause();
  else playAudio();
}

function updatePlayerUi() {
  renderMosaic();
  const track = getCurrentTrack();
  const playerBar = document.querySelector("#teh-player");
  const featureTitle = document.querySelector("#teh-feature-title");
  const featureTeaser = document.querySelector("#teh-feature-teaser");
  if (track && featureTitle) featureTitle.textContent = track.title;
  if (track && featureTeaser) featureTeaser.textContent = track.teaser || "";
  const featureDiscover = document.querySelector("#teh-feature-discover");
  if (track && featureDiscover) {
    featureDiscover.dataset.discover = track.id;
    featureDiscover.setAttribute("aria-label", "Discover the story of " + track.title);
    featureDiscover.hidden = !(track.story || track.lyrics);
  }
  const nowDiscover = document.querySelector("#teh-now-discover");
  if (track && nowDiscover) nowDiscover.hidden = !(track.story || track.lyrics);
  if (track) {
    featureAudioToggle.disabled = !usesAudio(track);
    setPlayIcon(featureAudioToggle.querySelector("span"), isPlaying);
    featureAudioToggle.setAttribute("aria-label", (isPlaying ? "Pause " : "Play ") + track.title);
    featureAudio.classList.toggle("is-loading", playPending && !isPlaying);
    featureAudioToggle.classList.toggle("is-loading", playPending && !isPlaying);
  }
  if (!track) {
    playerBar.hidden = true;
    return;
  }

  playerBar.hidden = false;
  const art = track.thumbnail || track.cover || "";
  const statusText = isPlaying ? "Now playing" : (!usesAudio(track) ? "Bearbetning pågår" : (playPending ? "Loading…" : "Paused"));
  document.querySelector("#teh-now").textContent = track.title;
  document.querySelector("#teh-now-art").src = art;
  document.querySelector("#teh-now-status").textContent = statusText;
  document.querySelector("#teh-full-now").textContent = track.title;
  document.querySelector("#teh-full-now-art").src = art;
  document.querySelector("#teh-full-status").textContent = statusText;

  document.querySelector("#teh-prev-track").disabled = currentTrackIndex <= 0;
  document.querySelector("#teh-next-track").disabled = currentTrackIndex >= playlist.length - 1;

  for (const id of ["teh-toggle", "teh-full-toggle"]) {
    const button = document.querySelector("#" + id);
    button.disabled = !usesAudio(track);
    setPlayIcon(button, isPlaying);
    button.classList.toggle("is-loading", playPending && !isPlaying);
    button.setAttribute("aria-label", (isPlaying ? "Pause " : "Play ") + track.title);
  }

  document.querySelectorAll("[data-play]").forEach((button) => {
    const buttonTrack = playlist.find((item) => item.id === button.dataset.play);
    const active = button.dataset.play === track.id && isPlaying;
    button.disabled = !usesAudio(buttonTrack);
    button.classList.toggle("is-playing", active);
    button.classList.toggle("is-loading", button.dataset.play === track.id && playPending && !isPlaying);
    setPlayIcon(button.querySelector("span"), active);
    button.setAttribute("aria-label", (active ? "Pause " : "Play ") + (buttonTrack?.title || "track"));
  });

  const discoverTrack = sheetTrackId ? playlist.find((item) => item.id === sheetTrackId) : null;
  if (discoverTrack) {
    const active = discoverTrack.id === track.id && isPlaying;
    const sheetPlay = document.querySelector("#teh-play");
    setPlayIcon(sheetPlay, active);
    sheetPlay.classList.toggle("is-loading", discoverTrack.id === track.id && playPending && !isPlaying);
    sheetPlay.setAttribute("aria-label", active ? "Pause " + discoverTrack.title : "Play " + discoverTrack.title);
  }
}

function formatReleaseDate(value) {
  const [year, month, day] = String(value || "").split("-").map(Number);
  if (!year) return "";
  if (!month) return String(year);
  const date = new Date(Date.UTC(year, month - 1, day || 1));
  return date.toLocaleDateString("en-GB", { timeZone: "UTC", year: "numeric", month: "long", ...(day ? { day: "numeric" } : {}) });
}

// Play counts from the stats endpoint: undefined until loaded, null when unavailable.
let trackStats;

function playsText(trackId) {
  if (trackStats === undefined) return statsEnabled ? "–" : "";
  const plays = trackStats?.[trackId];
  if (!plays?.total) return "";
  const number = (value) => Number(value || 0).toLocaleString("en-GB");
  return `${number(plays.total)} · ${number(plays.last30Days)} in the last 30 days`;
}

// Release facts under Info, as registered in MusicBrainz (playlist.json "release"),
// followed by the play count when there is one.
function renderReleaseInfo(release, plays = "") {
  const list = document.querySelector("#teh-release");
  const rows = [
    ...(release ? [
      ["Released", [formatReleaseDate(release.date), release.type].filter(Boolean).join(" · ")],
      ["Label", release.label],
      ["ISRC", release.isrc],
      ["Barcode", release.barcode]
    ] : []),
    ["Plays", plays]
  ].filter(([, value]) => value);
  list.replaceChildren(...rows.flatMap(([term, value]) => {
    const dt = document.createElement("dt");
    dt.textContent = term;
    const dd = document.createElement("dd");
    dd.textContent = value;
    return [dt, dd];
  }));
  list.hidden = rows.length === 0;
  document.querySelector("#teh-stats-note").hidden = !plays;
}

function renderTrackInfo(track) {
  renderReleaseInfo(track.release, playsText(track.id));
}

// Wide layout: Story, Lyrics and Info are tabs. Narrow layout: the tabs are
// hidden and all three run as one text with headings (see styles.css).
function setSection(name) {
  const reading = document.querySelector("#teh-reading");
  reading.dataset.active = name;
  for (const button of document.querySelectorAll("#teh-song [data-section]")) {
    button.setAttribute("aria-pressed", String(button.dataset.section === name));
  }
  reading.scrollTo({ top: 0 });
}

async function openDiscover(trackId) {
  const track = playlist.find((item) => item.id === trackId);
  if (!track) return;
  // With the mosaic, the story is on the back of the open cover instead.
  if (mosaic.isConnected) {
    openStory(trackId);
    return;
  }
  // When the sheet is already open (Previous/Next), remember its height so the
  // change to the new track's content can be animated.
  const startHeight = sheet.open && !sheetClosing && !wide.matches ? sheet.getBoundingClientRect().height : 0;
  // Hold that height while the new content (and its lyrics) loads.
  if (startHeight) {
    sheetResize?.cancel();
    sheet.style.height = `${startHeight}px`;
  }
  sheetClosing = false;
  sheetTrackId = trackId;
  setPlayerTucked(false);
  // The sheet glows in its own track's cover colour, which need not be the
  // playing track's (see #teh-song in styles.css).
  if (track.color) sheet.style.setProperty("--cover-color", track.color);
  else sheet.style.removeProperty("--cover-color");
  document.querySelector("#teh-title").textContent = track.title;
  document.querySelector("#teh-teaser").textContent = track.teaser;
  document.querySelector("#teh-soundcloud").href = track.links.soundcloud || "";
  document.querySelector("#teh-spotify").href = track.links.spotify || "";
  document.querySelector("#teh-spotify").hidden = !track.links.spotify;
  document.querySelector("#teh-soundcloud").hidden = !track.links.soundcloud;
  const youtubeLink = document.querySelector("#teh-youtube");
  youtubeLink.href = track.links.youtube || "";
  youtubeLink.hidden = !track.links.youtube;
  document.querySelector("#teh-musicbrainz").href = track.links.musicbrainz || "";
  document.querySelector("#teh-musicbrainz").hidden = !track.links.musicbrainz;
  renderTrackInfo(track);
  loadTrackStats().then((tracks) => {
    trackStats = tracks ?? trackStats ?? null;
    if (sheetTrackId === trackId) renderTrackInfo(track);
  });
  const credits = document.querySelector("#teh-credits");
  credits.textContent = track.credits;
  credits.hidden = !track.credits;
  paragraphs(document.querySelector("#teh-story-text"), track.story);
  paragraphs(document.querySelector("#teh-lyrics-text"), "");
  // Story, Lyrics and Info run as one text with headings, scrolled on its own.
  document.querySelector("#teh-story").hidden = !track.story;
  document.querySelector("#teh-lyrics").hidden = true;
  document.querySelector("#teh-reading").scrollTo({ top: 0 });
  document.querySelector("#teh-full-title").textContent = track.title;

  const lyrics = await loadLyrics(track);
  if (sheetTrackId === trackId) {
    paragraphs(document.querySelector("#teh-lyrics-text"), lyrics);
    document.querySelector("#teh-lyrics").hidden = !lyrics;
  }
  document.querySelector('[data-section="story"]').hidden = !track.story;
  document.querySelector('[data-section="lyrics"]').hidden = !lyrics;
  setSection(track.story ? "story" : (lyrics ? "lyrics" : "info"));

  if (!sheet.open) {
    // Non-modal, so the player footer stays visible and usable below the sheet.
    sheet.show();
    sheetBackdrop.hidden = false;
    sheet.getBoundingClientRect();
    sheet.classList.add("is-visible");
    sheetBackdrop.classList.add("is-visible");
    if (!reducedMotion.matches) {
      sheetSlide = wide.matches
        ? sheet.animate([{ transform: "translateX(100%)" }, { transform: "none" }], { duration: 250, easing, fill: "forwards" })
        : sheet.animate([{ "--sheet-top": sheetTop(collapsedSheetInset()) }, { "--sheet-top": "0px" }], { duration: 320, easing });
    }
  } else {
    // Reopened while closing: bring the dimmed backdrop back too.
    sheet.classList.add("is-visible");
    sheetBackdrop.hidden = false;
    sheetBackdrop.classList.add("is-visible");
    sheetSlide?.cancel();
    sheet.style.transform = "none";
  }
  updatePlayerUi();
  setDiscoverExpanded(true);
  if (startHeight && sheetTrackId === trackId) animateSheetHeight(startHeight);
}

// Tells assistive tech whether the footer's Discover toggles are open.
function setDiscoverExpanded(expanded) {
  for (const id of ["#teh-player-expand", "#teh-now-open"]) {
    document.querySelector(id).setAttribute("aria-expanded", String(expanded));
  }
  document.querySelector("#teh-player-expand").setAttribute("aria-label", expanded ? "Close Discover" : "Open Discover");
}

function animateSheetHeight(startHeight) {
  sheetResize?.cancel();
  sheet.style.height = "";
  const endHeight = sheet.getBoundingClientRect().height;
  if (reducedMotion.matches || wide.matches || Math.abs(endHeight - startHeight) < 1) return;
  sheetResize = sheet.animate(
    [{ height: `${startHeight}px` }, { height: `${endHeight}px` }],
    { duration: 250, easing }
  );
  sheetResize.onfinish = () => { sheetResize = null; };
}

// Narrow layout: the sheet and the player footer form one card. Opening grows
// the card up from the footer; closing shrinks it back down to the footer.
// --sheet-top moves the card's top edge down: styles.css clips the sheet there
// and moves its content down with it, so the content travels with the edge.
function sheetTop(top) {
  return `${Math.max(0, top)}px`;
}
function currentSheetTop() {
  return getComputedStyle(sheet).getPropertyValue("--sheet-top").trim() || "0px";
}
function collapsedSheetInset() {
  return sheet.getBoundingClientRect().height - document.querySelector("#teh-player").getBoundingClientRect().height;
}

function closeDiscover() {
  if (storyOpen) closeStory();
  if (!sheet.open || sheetClosing) return;
  sheetClosing = true;
  setDiscoverExpanded(false);
  sheetSlide?.cancel();
  sheet.classList.remove("is-visible");
  sheetBackdrop.classList.remove("is-visible");
  if (reducedMotion.matches) {
    sheet.close();
    sheetClosing = false;
    return;
  }
  sheetSlide = wide.matches
    ? sheet.animate([{ transform: getComputedStyle(sheet).transform }, { transform: "translateX(100%)" }], { duration: 250, easing, fill: "forwards" })
    : sheet.animate([{ "--sheet-top": currentSheetTop() }, { "--sheet-top": sheetTop(collapsedSheetInset()) }], { duration: 280, easing, fill: "forwards" });
  sheetSlide.onfinish = () => {
    sheet.close();
    sheetSlide.cancel();
    sheet.style.removeProperty("--sheet-top");
    sheetClosing = false;
  };
}

async function openFull() {
  if (!getCurrentTrack() || full.open) return;
  const track = getCurrentTrack();
  document.querySelector("#teh-full-title").textContent = track.title;
  document.querySelector("#teh-full-now").textContent = track.title;
  const fullArt = document.querySelector("#teh-full-art");
  fullArt.src = track.cover || track.thumbnail || "";
  fullArt.alt = track.title + " cover";
  fullArt.hidden = !fullArt.getAttribute("src");
  paragraphs(document.querySelector("#teh-full-lyrics"), "");
  const lyrics = await loadLyrics(track);
  paragraphs(document.querySelector("#teh-full-lyrics"), lyrics);
  full.showModal();
  document.querySelector("#teh-full-scroll").scrollTop = 0;
  if (!reducedMotion.matches) {
    document.querySelector("#teh-full-sheet").animate(
      [{ transform: "translateY(100%)" }, { transform: "translateY(0)" }],
      { duration: 280, easing }
    );
  }
}

function closeFull() {
  if (!full.open) return;
  if (reducedMotion.matches) {
    full.close();
    document.querySelector("#teh-now-open").focus();
    return;
  }
  const slide = document.querySelector("#teh-full-sheet").animate(
    [{ transform: "translateY(0)" }, { transform: "translateY(100%)" }],
    { duration: 250, easing, fill: "forwards" }
  );
  slide.onfinish = () => {
    full.close();
    slide.cancel();
    document.querySelector("#teh-now-open").focus();
  };
}

// Resolves which track to open on load, in priority order:
//  1. <meta name="teh-track"> - set by a dedicated, already-built
//     /tracks/<slug>/ page (see scripts/generate-seo-content.js).
//  2. The URL path itself, matched against each track's slug - covers a
//     /tracks/<slug>/ request for a track published after the last site
//     build: the bucket's error_document fallback (see
//     deploy/infra/storage.tf) serves this same shell for any path with no
//     dedicated page yet, so this lets it resolve correctly anyway,
//     without waiting for the next deploy.
//  3. A ?track=<id> query parameter - a plain, always-working link back
//     into the app for anything the above two can't resolve (for example,
//     right after "Publicera", before the slug is guaranteed unique).
function resolveInitialTrackIndex() {
  const index = linkedTrackIndex();
  deepLinked = index !== -1;
  if (deepLinked) return index;
  // The track featured in admin, the same one the site build puts at the
  // top of the home page (see scripts/generate-seo-content.js).
  const featured = playlist.findIndex((track) => track.featured);
  return featured !== -1 ? featured : 0;
}

function linkedTrackIndex() {
  const metaTrackId = document.querySelector('meta[name="teh-track"]')?.content;
  if (metaTrackId) {
    const index = playlist.findIndex((track) => track.id === metaTrackId);
    if (index !== -1) return index;
  }
  const pathSlug = (import.meta.env.BASE_URL === "/"
    ? location.pathname : location.pathname.slice(import.meta.env.BASE_URL.length - 1)).match(/^\/tracks\/([^/]+)\/?$/)?.[1];
  if (pathSlug) {
    const index = playlist.findIndex((track) => track.slug === pathSlug);
    if (index !== -1) return index;
  }
  const queryTrackId = new URLSearchParams(location.search).get("track");
  if (queryTrackId) {
    const index = playlist.findIndex((track) => track.id === queryTrackId);
    if (index !== -1) return index;
  }
  return -1;
}

// The track list is static HTML written at build time (see
// scripts/generate-seo-content.js), which is what search engines and AI
// crawlers read. Between a publish in admin and the next site build it
// lags behind playlist.json, so here it is brought in line for visitors:
// tracks published since the build get a row, rows of removed tracks go,
// teasers follow edits, and the order follows the playlist. A new track has
// no /tracks/<slug>/ page until that build, so its row has no link to one.
const ARROW_ICON = '<svg class="icon icon-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function createTrackRow(track) {
  const row = document.createElement("article");
  row.className = "row";
  row.setAttribute("aria-label", track.title);
  const art = track.thumbnail || track.cover;
  row.innerHTML = `
    <div class="thumb">
      <div class="track-art">${art ? '<img alt="" loading="lazy">' : '<div class="neutral-thumb" role="img" aria-label=""></div>'}</div>
      <button class="track cursor-interaction" type="button"><span aria-hidden="true"></span></button>
    </div>
    <div><strong class="track-name"></strong><p></p></div>
    ${track.story || track.lyrics ? `<button class="quiet cursor-interaction" type="button"><span class="desktop-wording">Discover ${ARROW_ICON}</span><span class="mobile-wording">Discover</span></button>` : ""}`;
  if (art) row.querySelector("img").src = art;
  const play = row.querySelector("[class~=track]");
  play.dataset.play = track.id;
  play.setAttribute("aria-label", "Play " + track.title);
  setPlayIcon(play.querySelector("span"), false);
  row.querySelector(".track-name").textContent = track.title;
  const discover = row.querySelector(".quiet");
  if (discover) {
    discover.dataset.discover = track.id;
    discover.setAttribute("aria-label", "Discover the story of " + track.title);
  }
  return row;
}

function syncTrackRows(tracks) {
  const container = document.querySelector("#teh-tracks .desktop-right");
  if (!container) return;
  const existing = new Map();
  for (const button of container.querySelectorAll(".row [data-play]")) existing.set(button.dataset.play, button.closest(".row"));
  const ids = new Set(tracks.map((track) => track.id));
  for (const [id, row] of existing) if (!ids.has(id)) row.remove();
  const rows = tracks.map((track) => {
    const row = existing.get(track.id) || createTrackRow(track);
    const teaser = row.querySelector(".track-name + p") || row.querySelector(".track-name").parentElement.appendChild(document.createElement("p"));
    if (teaser.textContent !== track.teaser) teaser.textContent = track.teaser;
    teaser.hidden = !track.teaser;
    return row;
  });
  const current = [...container.querySelectorAll(":scope > .row")];
  if (current.length === rows.length && current.every((row, index) => row === rows[index])) return;
  const anchor = container.querySelector(":scope > .about") || null;
  for (const row of rows) container.insertBefore(row, anchor);
}

// The cover mosaic (layout in src/mosaic.js, shared with the Trakks homepage).
// Once the playlist has loaded it takes the place of the featured cover and
// the track rows, which stay in the HTML for search engines. The playing
// track unfolds in place into a big tile with its text, waveform and
// controls; while those controls are on screen the player panel waits below
// the bottom edge, and it slides up as soon as they scroll away.
const mosaic = document.createElement("div");
mosaic.className = "mosaic";
mosaic.id = "teh-mosaic";
mosaic.setAttribute("aria-label", "Tracks");
const playerBar = document.querySelector("#teh-player");
const NEW_LABEL = "New";
const STORY_ICON = '<svg class="icon icon-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
// Set when the page was opened on a specific track (a /tracks/<slug>/ page or
// ?track=<id>): the page scrolls to that track's unfolded cover.
let deepLinked = false;
let mosaicKey = "";
let revealedId = null;

function mountMosaic() {
  if (mosaic.isConnected) return;
  const container = document.querySelector("#teh-tracks .desktop-right");
  if (!container) return;
  container.prepend(mosaic);
  root.append(storyPage);
  root.classList.add("has-mosaic");
  // Switching between the wide and narrow layout moves an open story between
  // the tile and the full page.
  wide.addEventListener("change", showStoryContent);
  const crumb = document.querySelector("#teh-artist-crumb");
  if (crumb) crumb.textContent = ARTIST_NAME;
  let frame = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      renderMosaic();
      tuckPlayer();
    });
  }).observe(mosaic);
  addEventListener("scroll", tuckPlayer, { passive: true });
}

// The selected track is always unfolded: on a plain visit that is the first
// cover (the featured track), ready to play, so its text and controls show
// what the page can do.
function openTrackId() {
  return getCurrentTrack()?.id ?? null;
}

// Playlist order, with the featured track (the one a plain visit opens on)
// moved to the front so it is the first cover.
function mosaicEntries() {
  const entries = playlist.map((track, index) => {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(track.release?.date || "") ? track.release.date : null;
    return { id: track.id, track, date, latest: index === 0 && !date };
  });
  const featured = entries.findIndex((entry) => entry.track.featured);
  if (featured > 0) entries.unshift(...entries.splice(featured, 1));
  return entries;
}

function textElement(tag, className, value) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = value;
  return element;
}

function buildTile(entry, open, insets, now) {
  const { track } = entry;
  const article = document.createElement("article");
  article.dataset.id = track.id;
  article.setAttribute("aria-label", track.title);
  const image = document.createElement("img");
  image.src = track.cover || track.thumbnail || "";
  image.alt = "";
  image.loading = "lazy";
  image.decoding = "async";
  article.append(image);
  if (!open && isNew(entry, now)) {
    const badge = textElement("span", "tile-new", NEW_LABEL);
    badge.style.cssText = `top:${insets.badgeTop}px;left:${insets.badgeLeft}px`;
    article.append(badge);
  }
  const meta = document.createElement("div");
  meta.className = "tile-meta";
  const copy = document.createElement("div");
  copy.className = "tile-copy";
  const label = textElement("span", "tile-artist", ARTIST_NAME);
  if (open) label.insertAdjacentHTML("afterbegin", '<span class="tile-eq" aria-hidden="true"><i></i><i></i><i></i></span>');
  copy.append(label, textElement("span", "tile-title", track.title));
  if (open) {
    if (track.teaser) copy.append(textElement("span", "tile-teaser", track.teaser));
    const progress = document.createElement("span");
    progress.className = "tile-progress";
    progress.innerHTML = '<span class="tile-elapsed">0:00</span><span class="tile-seek-wrap"><canvas class="tile-wave" aria-hidden="true"></canvas>' +
      '<input class="tile-seek" type="range" min="0" max="0" step="0.1" value="0" disabled></span><span class="tile-length">0:00</span>';
    progress.querySelector(".tile-seek").setAttribute("aria-label", "Seek in " + track.title);
    copy.append(progress);
    if (track.story || track.lyrics) {
      const discover = document.createElement("button");
      discover.type = "button";
      discover.className = "tile-discover cursor-interaction";
      discover.dataset.discover = track.id;
      discover.setAttribute("aria-label", "Discover the story of " + track.title);
      discover.innerHTML = `Discover the story ${STORY_ICON}`;
      copy.append(discover);
    }
  }
  const play = document.createElement("button");
  play.type = "button";
  play.className = "tile-play cursor-interaction";
  play.dataset.play = track.id;
  play.innerHTML = '<span aria-hidden="true"></span>';
  meta.append(copy, play);
  article.append(meta);
  return article;
}

function renderMosaic() {
  if (!mosaic.isConnected) return;
  const width = mosaic.clientWidth;
  const openId = openTrackId();
  const key = `${width}|${openId}|${playlist.length}`;
  if (!width || key === mosaicKey) return;
  mosaicKey = key;
  const now = Date.now();
  const entries = mosaicEntries();
  const units = unitsFor(width);
  const { height, tiles } = layout(pack(entries, units, now, openId), width, units);
  const existing = new Map([...mosaic.children].map((node) => [node.dataset.id, node]));
  for (const tile of tiles) {
    const entry = tile.track;
    let node = existing.get(entry.id);
    existing.delete(entry.id);
    // Tiles are kept between renders so they glide to their new places; one
    // that opens or closes is rebuilt from its old place.
    if (!node || node.classList.contains("open") !== tile.open || node.dataset.width !== String(width)) {
      const fresh = buildTile(entry, tile.open, tile.insets, now);
      if (node) {
        fresh.style.cssText = node.style.cssText;
        node.replaceWith(fresh);
        fresh.getBoundingClientRect();
      } else {
        mosaic.append(fresh);
      }
      node = fresh;
      const canvas = node.querySelector(".tile-wave");
      if (canvas) {
        if (currentEnergy) canvas.parentElement.classList.add("has-wave");
        waveResize?.observe(canvas);
      }
    }
    node.dataset.width = String(width);
    node.className = "tile" + (tile.big ? " big" : "") + (tile.open ? " open" : "");
    node.style.cssText = tileStyle(tile);
    node.querySelector(".tile-meta").style.cssText =
      `padding:0 ${tile.insets.right}px ${tile.insets.bottom}px ${tile.insets.left}px`;
  }
  for (const node of existing.values()) node.remove();
  mosaic.style.height = `${height}px`;
  updateAudioProgress();
  // A track the listener just picked unfolds where it is; bring it into view
  // once it has grown.
  if (openId && hasPlayed && openId !== revealedId) {
    revealedId = openId;
    setTimeout(() => revealOpenTile(true), reducedMotion.matches ? 0 : 460);
  }
  if (storyOpen) showStoryContent();
  tuckPlayer();
}

function openTileElement() {
  return mosaic.querySelector(".tile.open");
}

function headerBottom() {
  return document.querySelector("#teh-design > header")?.getBoundingClientRect().bottom || 0;
}

function revealOpenTile(smooth) {
  const tile = openTileElement();
  if (!tile) return;
  revealedId = tile.dataset.id;
  const top = headerBottom();
  const rect = tile.getBoundingClientRect();
  if (rect.top >= top && rect.bottom <= innerHeight) {
    tuckPlayer();
    return;
  }
  scrollBy({ top: rect.top - top - 8, behavior: smooth && !reducedMotion.matches ? "smooth" : "auto" });
  setTimeout(tuckPlayer, smooth ? 500 : 0);
}

function setPlayerTucked(tucked) {
  playerBar.classList.toggle("is-tucked", tucked);
  playerBar.inert = tucked;
}

function tuckPlayer() {
  if (!mosaic.isConnected) return;
  const tile = openTileElement();
  setPlayerTucked(Boolean(tile) && !storyOpen && !sheet.open && !full.open &&
    controlsOnScreen(tile.getBoundingClientRect(), headerBottom(), innerHeight));
}

// "Discover the story" with the mosaic: the open cover turns over like a
// record sleeve and its back carries the story, lyrics, facts and the artist.
// In the wide layout the back stays in the tile's own slanted shape; on a
// phone it fills the page. It follows the playing track, so Previous/Next
// and the covers on the back keep it in step.
const storyPage = document.createElement("section");
storyPage.className = "story-page";
storyPage.id = "teh-story-page";
storyPage.setAttribute("aria-label", "Story");
storyPage.hidden = true;
let storyOpen = false;
let storyTrackId = null;
let storyRequest = 0;
const TURN_ICON = '<svg class="icon icon-inline" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.5h4.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const SERVICES = [["spotify", "Spotify"], ["appleMusic", "Apple Music"], ["tidal", "Tidal"], ["soundcloud", "SoundCloud"], ["youtube", "YouTube"], ["musicbrainz", "MusicBrainz"]];

function artistAbout() {
  return document.querySelector("#about p:not(.about-signature)")?.textContent.trim() || "";
}

function storySection(name, heading) {
  const section = document.createElement("section");
  section.className = "story-section";
  section.dataset.part = name;
  section.append(textElement("h4", "story-heading", heading));
  return section;
}

/** The back of a cover: everything about the track, then the artist. */
function buildStory(track, { page }) {
  const back = document.createElement("div");
  back.className = "story" + (page ? " story-full" : "");
  back.dataset.track = track.id;
  const scroller = document.createElement("div");
  scroller.className = "story-scroll";

  const turn = document.createElement("button");
  turn.type = "button";
  turn.className = "story-turn cursor-interaction";
  turn.innerHTML = page ? `Close ${TURN_ICON}` : `Turn back ${TURN_ICON}`;
  turn.addEventListener("click", () => closeStory());

  if (page) {
    const cover = document.createElement("img");
    cover.className = "story-cover";
    cover.src = track.cover || track.thumbnail || "";
    cover.alt = track.title + " cover";
    scroller.append(cover);
  }
  const head = document.createElement("div");
  head.className = "story-head";
  if (!page) {
    const thumb = document.createElement("img");
    thumb.className = "story-thumb";
    thumb.src = track.thumbnail || track.cover || "";
    thumb.alt = "";
    head.append(thumb);
  }
  const titleBlock = document.createElement("div");
  const label = textElement("span", "tile-artist", ARTIST_NAME);
  label.insertAdjacentHTML("afterbegin", '<span class="tile-eq" aria-hidden="true"><i></i><i></i><i></i></span>');
  titleBlock.append(label, textElement("h3", "story-title", track.title));
  head.append(titleBlock);
  scroller.append(head);

  const chips = document.createElement("nav");
  chips.className = "story-chips";
  chips.setAttribute("aria-label", "Sections");
  for (const [name, text] of [["story", "Story"], ["lyrics", "Lyrics"], ["info", "Info"], ["artist", "Artist"]]) {
    const chip = textElement("button", "story-chip cursor-interaction", text);
    chip.type = "button";
    chip.dataset.jump = name;
    chips.append(chip);
  }
  scroller.append(chips);
  if (track.teaser) scroller.append(textElement("p", "story-teaser", track.teaser));

  const story = storySection("story", "Story");
  const storyText = document.createElement("div");
  paragraphs(storyText, track.story);
  story.append(storyText);
  story.hidden = !track.story;
  const lyrics = storySection("lyrics", "Lyrics");
  const lyricsText = document.createElement("div");
  lyricsText.className = "story-lyrics";
  lyrics.append(lyricsText);
  lyrics.hidden = true;

  const info = storySection("info", "Info");
  const facts = document.createElement("dl");
  facts.className = "story-facts";
  const release = track.release;
  const rows = [
    ["Released", release ? [formatReleaseDate(release.date), release.type].filter(Boolean).join(" · ") : ""],
    ["Label", release?.label], ["Credits", track.credits], ["ISRC", release?.isrc], ["Plays", playsText(track.id)]
  ].filter(([, value]) => value);
  for (const [term, value] of rows) facts.append(textElement("dt", "", term), textElement("dd", "", value));
  const links = document.createElement("div");
  links.className = "story-links";
  for (const [key, name] of SERVICES) {
    if (!track.links[key]) continue;
    const link = textElement("a", "story-link", name);
    link.href = track.links[key];
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    links.append(link);
  }
  info.append(facts, links);
  info.hidden = !rows.length && !links.children.length;

  const artist = storySection("artist", "Artist");
  artist.classList.add("story-artist");
  artist.append(textElement("h5", "story-artist-name", ARTIST_NAME));
  const about = artistAbout();
  if (about) artist.append(textElement("p", "story-about", about));
  const strip = document.createElement("div");
  strip.className = "story-strip";
  for (const other of playlist.filter((item) => item.id !== track.id).slice(0, 4)) {
    const cover = document.createElement("button");
    cover.type = "button";
    cover.className = "story-strip-item cursor-interaction";
    cover.dataset.play = other.id;
    cover.setAttribute("aria-label", "Play " + other.title);
    const image = document.createElement("img");
    image.src = other.thumbnail || other.cover || "";
    image.alt = "";
    image.loading = "lazy";
    cover.append(image, document.createElement("span"));
    strip.append(cover);
  }
  const all = textElement("button", "story-all cursor-interaction", `All ${playlist.length} tracks`);
  all.type = "button";
  all.addEventListener("click", () => {
    closeStory();
    scrollTo({ top: 0, behavior: reducedMotion.matches ? "auto" : "smooth" });
  });
  artist.append(strip, all);
  scroller.append(story, lyrics, info, artist);

  chips.addEventListener("click", (event) => {
    const part = event.target.closest("[data-jump]")?.dataset.jump;
    const target = part && scroller.querySelector(`[data-part="${part}"]`);
    if (target) scroller.scrollTo({ top: target.offsetTop - 12, behavior: reducedMotion.matches ? "auto" : "smooth" });
  });
  // Covers on the back play their track; the back then follows it.
  strip.addEventListener("click", (event) => {
    const button = event.target.closest("[data-play]");
    if (!button) return;
    event.stopPropagation();
    showTrackById(button.dataset.play, true);
  });

  back.append(turn, scroller);
  // Lyrics are a file of their own.
  const request = ++storyRequest;
  loadLyrics(track).then((text) => {
    if (request !== storyRequest || !text) return;
    paragraphs(lyricsText, text);
    lyrics.hidden = false;
  });
  return back;
}

function storyAsPage() {
  return !wide.matches;
}

/** Puts the current track's back where it belongs: on the open tile, or (on
 *  a phone) over the whole page. */
function showStoryContent() {
  const track = getCurrentTrack();
  if (!storyOpen || !track) return;
  const page = storyAsPage();
  const tile = openTileElement();
  mosaic.querySelectorAll(".tile.turned").forEach((node) => {
    if (page || node !== tile || node.dataset.id !== track.id) {
      node.classList.remove("turned");
      node.querySelector(".story")?.remove();
    }
  });
  if (page) {
    if (storyPage.firstElementChild?.dataset.track !== track.id) storyPage.replaceChildren(buildStory(track, { page: true }));
    if (storyPage.hidden) {
      storyPage.hidden = false;
      document.documentElement.classList.add("story-page-open");
      if (!reducedMotion.matches) {
        storyPage.animate([{ opacity: 0, transform: "perspective(1400px) rotateY(-70deg) scale(.6)" }, { opacity: 1, transform: "none" }],
          { duration: 380, easing });
      }
    }
  } else if (tile && tile.dataset.id === track.id && !tile.querySelector(".story")) {
    tile.append(buildStory(track, { page: false }));
    tile.classList.add("turned");
  }
  storyTrackId = track.id;
  tuckPlayer();
}

// The turn itself: the cover rotates edge-on, swaps to its other side, and
// rotates back. (A clip path rules out a real two-sided 3D card.)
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

function openStory(trackId) {
  // The story belongs to the open cover: Discover on another track opens
  // that track first, without starting playback.
  if (trackId && trackId !== getCurrentTrack()?.id) showTrackById(trackId, false);
  const hadTile = Boolean(openTileElement());
  renderMosaic();
  if (storyOpen) return;
  storyOpen = true;
  root.classList.add("story-open");
  setDiscoverExpanded(true);
  loadTrackStats().then((tracks) => {
    trackStats = tracks ?? trackStats ?? null;
  });
  if (storyAsPage()) {
    showStoryContent();
  } else if (hadTile) {
    revealOpenTile(true);
    turnTile(openTileElement(), showStoryContent);
  } else {
    // Let the cover unfold first, then turn it.
    setTimeout(() => {
      revealOpenTile(true);
      turnTile(openTileElement(), showStoryContent);
    }, reducedMotion.matches ? 0 : 480);
  }
}

function closeStory() {
  if (!storyOpen) return;
  storyOpen = false;
  storyTrackId = null;
  root.classList.remove("story-open");
  setDiscoverExpanded(false);
  if (!storyPage.hidden) {
    const finish = () => {
      storyPage.hidden = true;
      storyPage.replaceChildren();
      document.documentElement.classList.remove("story-page-open");
    };
    if (reducedMotion.matches) finish();
    else storyPage.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "perspective(1400px) rotateY(70deg) scale(.6)" }],
      { duration: 260, easing }).finished.then(finish);
  }
  const tile = mosaic.querySelector(".tile.turned");
  turnTile(tile, () => {
    tile?.classList.remove("turned");
    tile?.querySelector(".story")?.remove();
  });
  tuckPlayer();
}

async function loadPlaylist() {
  try {
    const response = await fetch(`${MEDIA_BASE}/${PLAYLIST_PATH}`, { cache: "no-cache" });
    if (!response.ok) throw new Error(`Playlist request failed with ${response.status}`);
    const loaded = normalizePlaylist(await response.json());
    playlist = loaded.length ? loaded : fallbackPlaylist;
    if (loaded.length) {
      syncTrackRows(loaded);
      mountMosaic();
    }
  } catch (error) {
    console.warn("Using fallback playlist.", error);
  }
  showTrack(resolveInitialTrackIndex(), false);
  if (deepLinked) requestAnimationFrame(() => revealOpenTile(false));
}

trackList.addEventListener("click", (event) => {
  const playButton = event.target.closest("[data-play]");
  if (playButton) {
    showTrackById(playButton.dataset.play, true);
    return;
  }
  const discoverButton = event.target.closest("[data-discover]");
  if (discoverButton) {
    openDiscover(discoverButton.dataset.discover);
    return;
  }
  // The rest of the row (title, teaser) is a larger target for the same
  // play/pause as the cover. Pointer only: the cover's button stays the one
  // keyboard and screen reader stop, so the row adds no extra tab stop.
  // Selecting text in the row does not start playback.
  if (event.target.closest("a, button, input") || String(getSelection?.() || "")) return;
  // A second click on the unfolded cover turns it over to its story.
  const openTile = event.target.closest(".tile.open");
  if (openTile) {
    if (!openTile.querySelector(".story")?.contains(event.target) && !storyOpen) {
      const track = playlist.find((item) => item.id === openTile.dataset.id);
      if (track?.story || track?.lyrics) openStory(track.id);
    }
    return;
  }
  // Any other cover plays and unfolds; an open story moves along to it.
  const rowPlay = event.target.closest(".row, .tile:not(.open)")?.querySelector("[data-play]");
  if (rowPlay && !rowPlay.disabled) showTrackById(rowPlay.dataset.play, true);
});

document.querySelector("#teh-toggle").addEventListener("click", toggleCurrentTrack);
featureAudioToggle.addEventListener("click", toggleCurrentTrack);
// One handler for every seek bar, the open tile's included (it is rebuilt
// when the tile changes).
root.addEventListener("input", (event) => {
  if (!seekInputs().includes(event.target)) return;
  seekingInput = event.target;
  updateAudioProgress();
});
root.addEventListener("change", (event) => {
  if (!seekInputs().includes(event.target)) return;
  if (audio.readyState >= HTMLMediaElement.HAVE_METADATA) audio.currentTime = Number(event.target.value);
  seekingInput = null;
  updateAudioProgress();
});

audio.addEventListener("playing", () => {
  hasStartedTrack = true;
  if (!usesAudio()) return;
  isPlaying = true;
  playPending = false;
  hasPlayed = true;
  updatePlayerUi();
});
audio.addEventListener("waiting", () => {
  if (!usesAudio()) return;
  playPending = true;
  updatePlayerUi();
});
audio.addEventListener("pause", () => {
  if (!usesAudio()) return;
  isPlaying = false;
  playPending = false;
  updatePlayerUi();
});
audio.addEventListener("ended", () => {
  if (usesAudio()) handleTrackFinished();
});
audio.addEventListener("error", () => {
  if (!usesAudio() || !audio.getAttribute("src")) return;
  console.warn("Audio file could not be played.", audio.error);
  isPlaying = false;
  playPending = false;
  updatePlayerUi();
});
for (const name of ["timeupdate", "durationchange", "loadedmetadata", "seeked", "emptied", "loadstart"]) {
  audio.addEventListener(name, updateAudioProgress);
}

if ("mediaSession" in navigator) {
  const handlers = {
    play: () => usesAudio() && playAudio(),
    pause: () => usesAudio() && audio.pause(),
    previoustrack: () => showPreviousTrack(true),
    nexttrack: () => showForwardTrack(true),
    seekto: (details) => {
      if (usesAudio() && typeof details.seekTime === "number") audio.currentTime = details.seekTime;
    }
  };
  for (const [action, handler] of Object.entries(handlers)) {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch {}
  }
}
document.querySelector("#teh-full-toggle").addEventListener("click", toggleCurrentTrack);
function openCurrentDiscover() {
  const track = getCurrentTrack();
  if (track) openDiscover(track.id);
}
// A click on the footer (outside the playback controls) toggles Discover.
function toggleCurrentDiscover() {
  if (mosaic.isConnected) {
    if (storyOpen) closeStory();
    else openCurrentDiscover();
    return;
  }
  if (sheet.open && !sheetClosing) closeDiscover();
  else openCurrentDiscover();
}
document.querySelector("#teh-now-open").addEventListener("click", toggleCurrentDiscover);
document.querySelector("#teh-player-expand").addEventListener("click", toggleCurrentDiscover);
document.querySelector("#teh-full-collapse").addEventListener("click", closeFull);
document.querySelector("#teh-full-close").addEventListener("click", closeFull);
document.querySelector("#teh-sheet-close").addEventListener("click", closeDiscover);

document.querySelector("#teh-play").addEventListener("click", () => {
  if (!sheetTrackId) return;
  showTrackById(sheetTrackId, true);
});
// With Discover open, the sheet follows the footer's Previous/Next.
function followInDiscover() {
  if (sheet.open && !sheetClosing && getCurrentTrack()) openDiscover(getCurrentTrack().id);
}
document.querySelector("#teh-prev-track").addEventListener("click", () => {
  showPreviousTrack(isPlaying || playPending);
  followInDiscover();
});
document.querySelector("#teh-next-track").addEventListener("click", () => {
  showForwardTrack(isPlaying || playPending);
  followInDiscover();
});


sheet.addEventListener("click", (event) => {
  const rect = sheet.getBoundingClientRect();
  const isOutsidePanel =
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom;
  if (isOutsidePanel) {
    closeDiscover();
    return;
  }

  const sectionButton = event.target.closest("[data-section]");
  if (sectionButton) setSection(sectionButton.dataset.section);
});

sheet.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeDiscover();
});
sheetBackdrop.addEventListener("click", closeDiscover);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && (sheet.open || storyOpen)) closeDiscover();
});

full.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeFull();
});

let opener = null;
root.addEventListener("click", (event) => {
  const discoverButton = event.target.closest("[data-discover]");
  if (discoverButton) opener = discoverButton;
});
sheet.addEventListener("close", () => {
  tuckPlayer();
  sheetBackdrop.hidden = true;
  sheetBackdrop.classList.remove("is-visible");
  sheetResize?.cancel();
  sheet.style.height = "";
  sheet.style.removeProperty("--sheet-top");
  if (opener) {
    opener.focus();
    opener = null;
  }
});

// Swipe down anywhere on the sheet to close it. Touch uses touch events so a
// swipe can start on a button or in the reading area (when it is scrolled to
// the top); a mouse drags with pointer events, away from controls.
const DRAG_START = 8;
const DRAG_CLOSE = 65;
let drag = null;
let suppressClickUntil = 0;

function moveSheet(offset) {
  if (!reducedMotion.matches) sheet.style.setProperty("--sheet-top", sheetTop(Math.min(offset, collapsedSheetInset())));
}
function endSheetDrag(offset) {
  if (offset > DRAG_CLOSE) {
    closeDiscover();
    return;
  }
  const from = sheet.style.getPropertyValue("--sheet-top");
  sheet.style.removeProperty("--sheet-top");
  if (from && !reducedMotion.matches) sheet.animate([{ "--sheet-top": from }, { "--sheet-top": "0px" }], { duration: 200, easing });
}

sheet.addEventListener("pointerdown", (event) => {
  if (event.pointerType === "touch") return;
  if (sheetClosing || wide.matches || !event.isPrimary || event.button !== 0) return;
  if (event.target.closest("button, a, input, select, textarea, .reading")) return;
  sheetSlide?.cancel();
  drag = { id: event.pointerId, y: event.clientY };
  sheet.setPointerCapture(event.pointerId);
});
sheet.addEventListener("pointermove", (event) => {
  if (drag?.id === event.pointerId) moveSheet(event.clientY - drag.y);
});
function finishPointerDrag(event) {
  if (drag?.id !== event.pointerId) return;
  const offset = event.clientY - drag.y;
  drag = null;
  endSheetDrag(offset);
}
sheet.addEventListener("pointerup", finishPointerDrag);
sheet.addEventListener("pointercancel", finishPointerDrag);

sheet.addEventListener("touchstart", (event) => {
  if (sheetClosing || wide.matches || event.touches.length !== 1) {
    drag = null;
    return;
  }
  const touch = event.touches[0];
  drag = { touch: true, x: touch.clientX, y: touch.clientY, scroller: event.target.closest(".reading"), active: false };
}, { passive: true });
sheet.addEventListener("touchmove", (event) => {
  if (!drag?.touch) return;
  const touch = event.touches[0];
  const dx = touch.clientX - drag.x;
  const dy = touch.clientY - drag.y;
  const atTop = !drag.scroller || drag.scroller.scrollTop <= 0;

  if (!drag.active) {
    if (!atTop || dy < -DRAG_START || Math.abs(dx) > Math.max(DRAG_START, dy)) {
      drag = null;
      return;
    }
    if (dy > 0 && event.cancelable) event.preventDefault();
    if (dy < DRAG_START) return;
    sheetSlide?.cancel();
    drag.active = true;
    drag.y = touch.clientY;
  }
  if (event.cancelable) event.preventDefault();
  moveSheet(touch.clientY - drag.y);
}, { passive: false });
function finishTouchDrag(event) {
  if (!drag?.touch) return;
  const wasActive = drag.active;
  const offset = event.type === "touchend" ? event.changedTouches[0].clientY - drag.y : 0;
  drag = null;
  if (!wasActive) return;
  suppressClickUntil = performance.now() + 500;
  endSheetDrag(offset);
}
sheet.addEventListener("touchend", finishTouchDrag);
sheet.addEventListener("touchcancel", finishTouchDrag);
// A swipe that started on a button must not also press it.
sheet.addEventListener("click", (event) => {
  if (performance.now() < suppressClickUntil) {
    event.preventDefault();
    event.stopPropagation();
  }
}, true);

// Portrait (narrow): the cover window sits at the top at 2/3 height. Dragging
// down on it opens it up to full height, pushing the track list down with
// it, and it springs back to 2/3 on release.
const featureBlock = document.querySelector(".mobile-feature");
let expandDrag = null;

function canExpandFeature() {
  return !wide.matches && matchMedia("(orientation: portrait)").matches && featureBlock && getComputedStyle(featureBlock).position === "sticky";
}
function startFeatureDrag(x, y) {
  if (!canExpandFeature() || reducedMotion.matches) return;
  const max = featureBlock.querySelector(".feature-audio-art").getBoundingClientRect().width / 3;
  expandDrag = { x, y, max, active: false };
}
// Returns true while the drag is ours, so the caller can stop the page scrolling.
function moveFeatureDrag(x, y) {
  if (!expandDrag) return false;
  const dx = x - expandDrag.x;
  const dy = y - expandDrag.y;
  if (!expandDrag.active) {
    // iOS decides on the first move whether the page scrolls, so claim any
    // move that is not clearly upward or sideways at once, before it does.
    if (dy < 0 || Math.abs(dx) > Math.abs(dy) + 8) {
      if (Math.abs(dx) > 8 || dy < -8) expandDrag = null;
      return false;
    }
    if (dy < 8) return true;
    expandDrag.active = true;
    featureBlock.classList.remove("is-settling");
  }
  const expand = Math.min(expandDrag.max, Math.max(0, dy));
  featureBlock.style.setProperty("--expand", `${expand}px`);
  // Gone by half way, so the title is out of the way of the opening cover.
  featureBlock.style.setProperty("--expand-fade", String(Math.max(0, 1 - expand / (expandDrag.max / 2))));
  featureBlock.style.setProperty("--expand-shade", String(1 - expand / expandDrag.max));
  return true;
}
function endFeatureDrag() {
  if (!expandDrag) return;
  const { active } = expandDrag;
  expandDrag = null;
  if (!active) return;
  featureBlock.classList.add("is-settling");
  featureBlock.style.removeProperty("--expand");
  featureBlock.style.removeProperty("--expand-fade");
  featureBlock.style.removeProperty("--expand-shade");
}

featureBlock?.addEventListener("touchstart", (event) => {
  if (event.touches.length !== 1 || event.target.closest("button, a, input")) return;
  startFeatureDrag(event.touches[0].clientX, event.touches[0].clientY);
}, { passive: true });
featureBlock?.addEventListener("touchmove", (event) => {
  const touch = event.touches[0];
  if (moveFeatureDrag(touch.clientX, touch.clientY) && event.cancelable) event.preventDefault();
}, { passive: false });
featureBlock?.addEventListener("touchend", endFeatureDrag);
featureBlock?.addEventListener("touchcancel", endFeatureDrag);
// Mouse drag, so it also works with a pointer.
featureBlock?.addEventListener("pointerdown", (event) => {
  if (event.pointerType === "touch" || event.button !== 0 || event.target.closest("button, a, input")) return;
  startFeatureDrag(event.clientX, event.clientY);
  if (expandDrag) featureBlock.setPointerCapture(event.pointerId);
});
featureBlock?.addEventListener("pointermove", (event) => {
  if (event.pointerType !== "touch") moveFeatureDrag(event.clientX, event.clientY);
});
featureBlock?.addEventListener("pointerup", (event) => {
  if (event.pointerType !== "touch") endFeatureDrag();
});
featureBlock?.addEventListener("dragstart", (event) => event.preventDefault());
featureBlock?.addEventListener("transitionend", (event) => {
  if (event.propertyName === "height") featureBlock.classList.remove("is-settling");
});

loadPlaylist();
