// Cover mosaic and mini player for the Trakks homepage.
//
// build-trakks-directory.js inlines this file into the static index.html as a
// module script (with the `export` keywords stripped), and the tests import it
// directly. Everything above boot() is pure layout logic with no DOM access.
//
// The mosaic is a set of bands, each two rows tall. A band column holds either
// one big tile (two units wide, the full band tall) or two stacked square
// tiles. Tiles are cut along shared lines, so neighbours meet without gaps:
// column edges lean in a herringbone (the lean flips between the upper and the
// lower row), and row seams are a shallow zigzag with a vertex every unit.

export const MOSAIC = {
  verticalDegrees: 5,
  horizontalDegrees: 5,
  newWeight: 10,
  newDays: 120
};

const DAY = 864e5;

/** A track is new for newDays after its release date. Undated tracks count as
 *  new when they are the latest in their artist's playlist. */
export function isNew(track, now) {
  if (track.date) {
    const released = Date.parse(track.date);
    return Number.isFinite(released) && now - released <= MOSAIC.newDays * DAY;
  }
  return Boolean(track.latest);
}

/** Weighted random order (Efraimidis–Spirakis): new tracks are newWeight
 *  times as likely to come first. */
export function weightedOrder(tracks, now, random = Math.random) {
  return tracks
    .map((track) => ({ track, key: random() ** (1 / (isNew(track, now) ? MOSAIC.newWeight : 1)) }))
    .sort((a, b) => b.key - a.key)
    .map((entry) => entry.track);
}

export function unitsFor(width) {
  if (width < 600) return 2;
  if (width < 1000) return 4;
  if (width < 1600) return 6;
  return 8;
}

// On a phone a big tile fills the whole width and has no neighbour to be cut
// against, so only the first band gets one, as a hero.
function bigCap(units, bandIndex) {
  return units === 2 ? (bandIndex === 0 ? 1 : 0) : Math.floor(units / 3);
}

export function pack(order, units, now) {
  const list = order.slice();
  const bands = [];
  // The phone hero is the first new track in the order, if there is one.
  const firstNew = units === 2 ? list.findIndex((track) => isNew(track, now)) : -1;
  if (firstNew > 0) list.unshift(...list.splice(firstNew, 1));
  while (list.length) {
    const cols = [];
    const cap = bigCap(units, bands.length);
    let used = 0;
    let bigs = 0;
    while (used < units && list.length) {
      const track = list.shift();
      if (isNew(track, now) && units - used >= 2 && bigs < cap) {
        cols.push({ w: 2, tiles: [{ track, span: "full", big: true }] });
        used += 2;
        bigs += 1;
        continue;
      }
      // Pair with the next track that would not get a big tile of its own.
      let partnerIndex = list.findIndex((other) => !isNew(other, now));
      if (partnerIndex < 0) partnerIndex = list.length ? 0 : -1;
      const partner = partnerIndex >= 0 ? list.splice(partnerIndex, 1)[0] : null;
      cols.push({
        w: 1,
        tiles: partner
          ? [{ track, span: "top" }, { track: partner, span: "bottom" }]
          : [{ track, span: "full" }]
      });
      used += 1;
    }
    bands.push({ cols, used });
  }
  return bands;
}

const rad = (degrees) => degrees * Math.PI / 180;

/** Returns the mosaic height and, for every tile, its bounding box, its
 *  clip polygon (relative to the box) and the insets that keep its text and
 *  badge inside the cut edges. */
export function layout(bands, width, units) {
  const unit = width / units;
  const h = unit;
  const H = 2 * h;
  const lean = Math.tan(rad(MOSAIC.verticalDegrees));
  const amp = Math.tan(rad(MOSAIC.horizontalDegrees)) * unit / 2;
  const lastSeam = bands.length * 2;

  // Row seam j: a zigzag across the full width, straight at the outer edges.
  const seam = (j) => (j === 0 || j === lastSeam) ? () => j * h : (x) => {
    const m = Math.floor(x / unit);
    const f = x / unit - m;
    const s = (i) => ((i + j) % 2 ? 1 : -1) * amp;
    return j * h + s(m) + (s(m + 1) - s(m)) * f;
  };
  // Where a column edge x = V(y) crosses a seam y = S(x). Both slopes are far
  // below 1, so fixed-point iteration converges in a few steps.
  const meet = (V, S) => {
    let y = S(V(S(0)));
    for (let i = 0; i < 16; i += 1) y = S(V(y));
    return [V(y), y];
  };

  const tiles = [];
  bands.forEach((band, bandIndex) => {
    const top = bandIndex * H;
    const middle = top + h;
    const stretch = width / (band.used * unit); // the last band fills the width
    const X = [0];
    band.cols.forEach((col) => X.push(X[X.length - 1] + col.w * unit * stretch));
    const n = band.cols.length;
    const edge = (k) => (k === 0 || k === n)
      ? () => X[k]
      : (y) => X[k] + lean * (Math.abs(y - middle) - h / 2);

    band.cols.forEach((col, colIndex) => {
      const L = edge(colIndex);
      const R = edge(colIndex + 1);
      for (const tile of col.tiles) {
        const [j0, j1] = tile.span === "top" ? [2 * bandIndex, 2 * bandIndex + 1]
          : tile.span === "bottom" ? [2 * bandIndex + 1, 2 * bandIndex + 2]
            : [2 * bandIndex, 2 * bandIndex + 2];
        const T = seam(j0);
        const B = seam(j1);
        const TL = meet(L, T);
        const TR = meet(R, T);
        const BR = meet(R, B);
        const BL = meet(L, B);
        const vertices = (a, b) => {
          const xs = [];
          for (let m = Math.ceil(a / unit + 1e-6); m * unit < b - 1e-6; m += 1) xs.push(m * unit);
          return xs;
        };
        const topPoints = [TL, ...vertices(TL[0], TR[0]).map((x) => [x, T(x)]), TR];
        const bottomPoints = [BR, ...vertices(BL[0], BR[0]).reverse().map((x) => [x, B(x)]), BL];
        const kinked = (a, b) => a[1] < middle && middle < b[1];
        const rightPoints = kinked(TR, BR) ? [[R(middle), middle]] : [];
        const leftPoints = kinked(TL, BL) ? [[L(middle), middle]] : [];
        const points = [...topPoints, ...rightPoints, ...bottomPoints, ...leftPoints];

        const minX = Math.min(...points.map((p) => p[0]));
        const maxX = Math.max(...points.map((p) => p[0]));
        const minY = Math.min(...points.map((p) => p[1]));
        const maxY = Math.max(...points.map((p) => p[1]));

        const textHeight = tile.big ? 120 : 78;
        const bottomHigh = Math.min(...bottomPoints.map((p) => p[1]));
        const zone = [bottomHigh - textHeight, maxY];
        if (bottomHigh - textHeight < middle && middle < maxY) zone.push(middle);
        const topLow = Math.max(...topPoints.map((p) => p[1]));

        tiles.push({
          track: tile.track,
          big: Boolean(tile.big),
          box: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
          polygon: points.map(([x, y]) => [x - minX, y - minY]),
          insets: {
            left: Math.max(...zone.map(L)) - minX + 12,
            right: maxX - Math.min(...zone.map(R)) + 10,
            bottom: maxY - bottomHigh + 11,
            badgeTop: topLow - minY + 10,
            badgeLeft: Math.max(L(topLow), L(topLow + 26)) - minX + 12
          }
        });
      }
    });
  });
  return { height: bands.length * H, tiles };
}

// ---------------------------------------------------------------------------
// Browser side

// The same icons as the artist pages (src/app.js).
const PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.6v12.8a1 1 0 0 0 1.53.85l10-6.4a1 1 0 0 0 0-1.7l-10-6.4A1 1 0 0 0 8 5.6z"/></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.2"/><rect x="14" y="5" width="4" height="14" rx="1.2"/></svg>';

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** Bar heights (0–1) for a waveform of `bars` bars: the mean energy over each
 *  bar's stretch of the track, as on the artist pages. */
export function waveBars(energy, bars) {
  const perBar = energy.length / bars;
  const heights = [];
  for (let bar = 0; bar < bars; bar += 1) {
    const start = Math.floor(bar * perBar);
    const end = Math.max(start + 1, Math.min(energy.length, Math.ceil((bar + 1) * perBar)));
    let sum = 0;
    for (let i = start; i < end; i += 1) sum += energy[i];
    heights.push(sum / (end - start) / 255);
  }
  return heights;
}

const WAVE_BAR = 3;
const WAVE_GAP = 2;

function boot() {
  const dataElement = document.getElementById("trakks-tracks");
  const root = document.getElementById("mosaic");
  if (!dataElement || !root) return;
  const tracks = JSON.parse(dataElement.textContent);
  if (!tracks.length) return;

  const now = Date.now();
  const order = weightedOrder(tracks, now);
  const audio = new Audio();
  audio.preload = "none";

  const player = document.getElementById("player");
  const $ = (selector) => player.querySelector(selector);
  const nowLink = $(".player-now");
  const nowCover = $(".player-now img");
  const nowTitle = $(".player-title");
  const nowArtist = $(".player-artist");
  const toggleButton = $(".player-play");
  const seek = $(".player-seek");
  const seekWrap = $(".player-seek-wrap");
  const wave = $(".player-wave");
  const elapsed = $(".player-elapsed");
  const length = $(".player-length");
  const energyCache = new Map();
  let energy = null;
  let current = null;
  let lastWidth = 0;
  let dragging = false;

  function render() {
    const width = root.clientWidth;
    if (!width || width === lastWidth) return;
    lastWidth = width;
    const units = unitsFor(width);
    const { height, tiles } = layout(pack(order, units, now), width, units);
    const fragment = document.createDocumentFragment();
    for (const tile of tiles) {
      const { track, box, polygon, insets } = tile;
      const article = document.createElement("article");
      article.className = "tile" + (tile.big ? " big" : "");
      article.dataset.id = track.id;
      article.style.cssText = `left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px;--accent:${track.accent};` +
        `clip-path:polygon(${polygon.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(",")})`;

      const image = document.createElement("img");
      image.src = track.cover;
      image.alt = "";
      image.loading = "lazy";
      image.decoding = "async";
      article.append(image);

      if (isNew(track, now)) {
        const badge = document.createElement("span");
        badge.className = "new";
        badge.textContent = "Ny";
        badge.style.cssText = `top:${insets.badgeTop}px;left:${insets.badgeLeft}px`;
        article.append(badge);
      }

      const meta = document.createElement("div");
      meta.className = "meta";
      meta.style.cssText = `padding:0 ${insets.right}px ${insets.bottom}px ${insets.left}px`;
      const link = document.createElement("a");
      link.href = track.href;
      const artist = document.createElement("span");
      artist.className = "artist";
      artist.textContent = track.artist;
      const title = document.createElement("span");
      title.className = "title";
      title.textContent = track.title;
      link.append(artist, title);
      const play = document.createElement("button");
      play.type = "button";
      play.className = "play";
      play.setAttribute("aria-label", `Spela ${track.title} med ${track.artist}`);
      meta.append(link, play);
      article.append(meta);
      fragment.append(article);
    }
    root.style.height = `${height}px`;
    root.replaceChildren(fragment);
    syncState();
  }

  function syncState() {
    const playing = Boolean(current) && !audio.paused;
    for (const tile of root.children) {
      const isCurrent = Boolean(current) && tile.dataset.id === current.id;
      tile.classList.toggle("current", isCurrent);
      const button = tile.querySelector(".play");
      button.innerHTML = isCurrent && playing ? PAUSE_ICON : PLAY_ICON;
      button.setAttribute("aria-pressed", String(isCurrent && playing));
    }
    toggleButton.innerHTML = playing ? PAUSE_ICON : PLAY_ICON;
    toggleButton.setAttribute("aria-label", playing ? "Pausa" : "Spela");
  }

  // The track's energy curve ({rate, data: base64 bytes 0–255}), drawn as the
  // seek bar. Without one the plain line stays.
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
    seekWrap.classList.remove("has-wave");
    if (!track.energy) return;
    loadEnergy(track.energy).then((values) => {
      if (!values?.length || current !== track) return;
      energy = values;
      seekWrap.classList.add("has-wave");
      drawWave();
    });
  }

  function progress() {
    return Number.isFinite(audio.duration) && audio.duration > 0 ? audio.currentTime / audio.duration : 0;
  }

  function drawWave() {
    if (!energy || !wave.clientWidth) return;
    const ratio = window.devicePixelRatio || 1;
    const width = wave.clientWidth;
    const height = wave.clientHeight;
    if (wave.width !== Math.round(width * ratio) || wave.height !== Math.round(height * ratio)) {
      wave.width = Math.round(width * ratio);
      wave.height = Math.round(height * ratio);
    }
    const context = wave.getContext("2d");
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const bars = Math.max(1, Math.floor((width + WAVE_GAP) / (WAVE_BAR + WAVE_GAP)));
    const played = progress() * bars;
    waveBars(energy, bars).forEach((value, bar) => {
      const barHeight = Math.max(2, value * height);
      context.fillStyle = bar < played ? current.accent : "rgba(248, 245, 239, 0.35)";
      context.beginPath();
      context.roundRect(bar * (WAVE_BAR + WAVE_GAP), (height - barHeight) / 2, WAVE_BAR, barHeight, 1);
      context.fill();
    });
  }

  function showProgress() {
    const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
    seek.max = String(duration);
    seek.disabled = duration <= 0;
    if (!dragging) seek.value = String(audio.currentTime);
    seek.style.setProperty("--progress", `${progress() * 100}%`);
    elapsed.textContent = formatTime(audio.currentTime);
    length.textContent = formatTime(duration);
    drawWave();
  }

  function start(track) {
    current = track;
    audio.src = track.audio;
    nowCover.src = track.cover;
    nowLink.href = track.href;
    nowTitle.textContent = track.title;
    nowArtist.textContent = track.artist;
    player.style.setProperty("--accent", track.accent);
    if (track.color) player.style.setProperty("--cover-color", track.color);
    else player.style.removeProperty("--cover-color");
    player.hidden = false;
    document.body.classList.add("has-player");
    showEnergy(track);
    showProgress();
    if ("mediaSession" in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title, artist: track.artist, artwork: [{ src: track.cover, sizes: "500x500", type: "image/jpeg" }]
      });
    }
    audio.play().catch(() => syncState());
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
  function step(offset) {
    const index = order.findIndex((track) => track.id === current?.id);
    const next = order[index + offset];
    if (next) start(next);
    return Boolean(next);
  }

  root.addEventListener("click", (event) => {
    const button = event.target.closest(".play");
    if (!button) return;
    const track = tracks.find((item) => item.id === button.closest(".tile").dataset.id);
    if (track) toggle(track);
  });
  toggleButton.addEventListener("click", () => current && toggle(current));
  $(".player-prev").addEventListener("click", () => {
    if (audio.currentTime > 3 || !step(-1)) audio.currentTime = 0;
  });
  $(".player-next").addEventListener("click", () => step(1));
  seek.addEventListener("pointerdown", () => { dragging = true; });
  seek.addEventListener("pointerup", () => { dragging = false; });
  seek.addEventListener("pointercancel", () => { dragging = false; });
  seek.addEventListener("input", () => {
    audio.currentTime = Number(seek.value);
    showProgress();
  });
  for (const type of ["timeupdate", "durationchange", "loadedmetadata", "seeked"]) audio.addEventListener(type, showProgress);
  audio.addEventListener("play", syncState);
  audio.addEventListener("pause", syncState);
  audio.addEventListener("ended", () => {
    if (!step(1)) syncState();
  });
  if ("mediaSession" in navigator) {
    navigator.mediaSession.setActionHandler("previoustrack", () => step(-1));
    navigator.mediaSession.setActionHandler("nexttrack", () => step(1));
  }

  let frame = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(render);
  }).observe(root);
  new ResizeObserver(drawWave).observe(wave);
  render();
}

if (typeof document !== "undefined") boot();
