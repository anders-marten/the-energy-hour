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
import { weightedOrder, unitsFor, pack, layout, tileStyle, isNew, waveBars, controlsOnScreen } from "../../src/mosaic.js";

// The same icons as the artist pages (src/app.js).
const PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.6v12.8a1 1 0 0 0 1.53.85l10-6.4a1 1 0 0 0 0-1.7l-10-6.4A1 1 0 0 0 8 5.6z"/></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.2"/><rect x="14" y="5" width="4" height="14" rx="1.2"/></svg>';
const ARROW_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const WAVE_BAR = 3;
const WAVE_GAP = 2;

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function boot() {
  const dataElement = document.getElementById("trakks-tracks");
  const root = document.getElementById("mosaic");
  if (!dataElement || !root) return;
  const tracks = JSON.parse(dataElement.textContent);
  if (!tracks.length) return;
  const artists = JSON.parse(document.getElementById("trakks-artists")?.textContent || "[]");

  const now = Date.now();
  const order = weightedOrder(tracks, now);
  // The first cover, which the page opens on, is a new release when there is one.
  const firstNew = order.findIndex((track) => isNew(track, now));
  if (firstNew > 0) order.unshift(...order.splice(firstNew, 1));
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const audio = new Audio();
  audio.preload = "none";

  const player = document.getElementById("player");
  const $ = (selector) => player.querySelector(selector);
  const nowLink = $(".player-now");
  const nowCover = $(".player-now img");
  const nowTitle = $(".player-title");
  const nowArtist = $(".player-artist");
  const toggleButton = $(".player-play");
  const energyCache = new Map();
  let energy = null;
  let current = null;
  let lastWidth = 0;
  let dragging = null;

  // ---- the mosaic --------------------------------------------------------

  function text(tag, className, value) {
    const element = document.createElement(tag);
    element.className = className;
    element.textContent = value;
    return element;
  }

  function buildTile(track, open, insets) {
    const article = document.createElement("article");
    article.dataset.id = track.id;
    article.style.setProperty("--accent", track.accent);
    const image = document.createElement("img");
    image.src = track.cover;
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    article.append(image);

    if (!open && isNew(track, now)) {
      const badge = text("span", "new", "Ny");
      badge.style.cssText = `top:${insets.badgeTop}px;left:${insets.badgeLeft}px`;
      article.append(badge);
    }

    const meta = document.createElement("div");
    meta.className = "meta";
    meta.style.cssText = `padding:0 ${insets.right}px ${insets.bottom}px ${insets.left}px`;
    // Covers stay on this page: a click plays (see the click handler), and
    // the way to the artist is on the back of the cover.
    const copy = document.createElement("div");
    copy.className = "copy";
    const label = text("span", "artist", track.artist);
    if (open) label.insertAdjacentHTML("afterbegin", '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>');
    copy.append(label, text("span", "title", track.title));
    if (open) {
      if (track.teaser) copy.append(text("span", "teaser", track.teaser));
      const progress = document.createElement("span");
      progress.className = "tile-progress";
      progress.innerHTML = '<span class="tile-elapsed">0:00</span><span class="seek-wrap"><canvas class="wave" aria-hidden="true"></canvas>' +
        '<input class="seek" type="range" min="0" max="0" step="0.1" value="0" disabled></span><span class="tile-length">0:00</span>';
      progress.querySelector(".seek").setAttribute("aria-label", `Position i ${track.title}`);
      copy.append(progress);
      if (track.story || track.lyrics) {
        const discover = document.createElement("button");
        discover.type = "button";
        discover.className = "discover";
        discover.innerHTML = `Upptäck historien ${ARROW_ICON}`;
        copy.append(discover);
      }
    }
    const play = document.createElement("button");
    play.type = "button";
    play.className = "play";
    meta.append(copy, play);
    article.append(meta);
    return article;
  }

  function render(force = false) {
    const width = root.clientWidth;
    if (!width || (width === lastWidth && !force)) return;
    lastWidth = width;
    const units = unitsFor(width);
    const { height, tiles } = layout(pack(order, units, now, current?.id ?? null), width, units);
    const existing = new Map([...root.children].map((node) => [node.dataset.id, node]));
    for (const tile of tiles) {
      const { track, open, big } = tile;
      let node = existing.get(track.id);
      existing.delete(track.id);
      // Tiles are kept between renders so they glide to their new places.
      if (!node || node.classList.contains("open") !== open || node.dataset.width !== String(width)) {
        const fresh = buildTile(track, open, tile.insets);
        if (node) {
          // Start from the old place, so the new content still glides.
          fresh.style.cssText = node.style.cssText;
          node.replaceWith(fresh);
          fresh.getBoundingClientRect();
        } else {
          root.append(fresh);
        }
        node = fresh;
      }
      node.dataset.width = String(width);
      node.className = "tile" + (big ? " big" : "") + (open ? " open" : "");
      node.style.cssText = `${tileStyle(tile)};--accent:${track.accent}`;
      node.querySelector(".meta").style.cssText =
        `padding:0 ${tile.insets.right}px ${tile.insets.bottom}px ${tile.insets.left}px`;
    }
    for (const node of existing.values()) node.remove();
    root.style.height = `${height}px`;
    syncState();
    showProgress();
    if (storyOpen) showStory();
  }

  function openTile() {
    return root.querySelector(".tile.open");
  }

  // ---- state and progress ------------------------------------------------

  function syncState() {
    const playing = Boolean(current) && !audio.paused;
    for (const tile of root.children) {
      const isCurrent = Boolean(current) && tile.dataset.id === current.id;
      const track = tracks.find((item) => item.id === tile.dataset.id);
      const button = tile.querySelector(".play");
      button.innerHTML = isCurrent && playing ? PAUSE_ICON : PLAY_ICON;
      button.setAttribute("aria-label", `${isCurrent && playing ? "Pausa" : "Spela"} ${track.title} med ${track.artist}`);
      tile.classList.toggle("playing", isCurrent && playing);
    }
    toggleButton.innerHTML = playing ? PAUSE_ICON : PLAY_ICON;
    toggleButton.setAttribute("aria-label", playing ? "Pausa" : "Spela");
  }

  function seeks() {
    return [...document.querySelectorAll(".player-seek, .tile.open .seek")];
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
    });
  }

  function drawWaves() {
    for (const canvas of document.querySelectorAll(".player-wave, .tile.open .wave")) {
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
      context.fillStyle = bar < played ? current.accent : "rgba(248, 245, 239, 0.35)";
      context.beginPath();
      context.roundRect(bar * (WAVE_BAR + WAVE_GAP), (height - barHeight) / 2, WAVE_BAR, barHeight, 1);
      context.fill();
    });
  }

  // ---- the player panel steps aside for the open tile ----------------------

  function tuck() {
    const tile = openTile();
    const bar = document.querySelector(".bar").getBoundingClientRect().bottom;
    const tucked = Boolean(tile) && !storyOpen && controlsOnScreen(tile.getBoundingClientRect(), bar, innerHeight);
    player.classList.toggle("tucked", tucked);
    player.inert = tucked;
  }

  // Brings the open tile into view if it is not already, once it has grown.
  function reveal() {
    const tile = openTile();
    if (!tile) return;
    const bar = document.querySelector(".bar").getBoundingClientRect().bottom;
    const rect = tile.getBoundingClientRect();
    if (rect.top >= bar && rect.bottom <= innerHeight) return;
    scrollBy({ top: rect.top - bar - 12, behavior: reducedMotion.matches ? "auto" : "smooth" });
  }


  // ---- "Upptäck historien": the cover turns over -------------------------
  // On a wide screen the open cover rotates and its back, in the same slanted
  // shape, carries the story, lyrics, facts and the artist. On a phone the
  // same content slides up from the bottom as a sheet joined to the player
  // panel, like Discover on the artist pages. It follows the playing track.

  const TURN_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.5h4.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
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
      .toLocaleDateString("sv-SE", { timeZone: "UTC", year: "numeric", month: "long", ...(day ? { day: "numeric" } : {}) });
  }

  function section(name, heading) {
    const element = document.createElement("section");
    element.className = "back-section";
    element.dataset.part = name;
    element.append(text("h4", "back-heading", heading));
    return element;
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

    const turn = document.createElement("button");
    turn.type = "button";
    turn.className = "back-turn";
    turn.innerHTML = `${page ? "Stäng" : "Vänd tillbaka"} ${TURN_ICON}`;
    turn.addEventListener("click", closeStory);

    const head = document.createElement("div");
    head.className = "back-head";
    const thumb = document.createElement("img");
    thumb.className = "back-thumb";
    thumb.src = track.cover;
    thumb.alt = "";
    head.append(thumb);
    const titles = document.createElement("div");
    const label = text("span", "artist", track.artist);
    label.insertAdjacentHTML("afterbegin", '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>');
    titles.append(label, text("h3", "back-title", track.title));
    head.append(titles);
    scroller.append(head);

    const chips = document.createElement("nav");
    chips.className = "back-chips";
    chips.setAttribute("aria-label", "Avsnitt");
    for (const [name, label] of [["story", "Berättelse"], ["lyrics", "Text"], ["info", "Info"], ["artist", "Artist"]]) {
      const chip = text("button", "back-chip", label);
      chip.type = "button";
      chip.dataset.jump = name;
      chips.append(chip);
    }
    scroller.append(chips);
    if (track.teaser) scroller.append(text("p", "back-teaser", track.teaser));

    const story = section("story", "Berättelse");
    const storyText = document.createElement("div");
    paragraphs(storyText, track.story);
    story.append(storyText);
    story.hidden = !track.story;
    const lyrics = section("lyrics", "Text");
    const lyricsText = document.createElement("div");
    lyricsText.className = "back-lyrics";
    lyrics.append(lyricsText);
    lyrics.hidden = true;

    const info = section("info", "Info");
    const facts = document.createElement("dl");
    facts.className = "back-facts";
    const release = track.release || {};
    const rows = [
      ["Släppt", [releaseDate(release.date), release.type].filter(Boolean).join(" · ")],
      ["Bolag", release.label], ["Upphov", track.credits], ["ISRC", release.isrc]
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
    const strip = document.createElement("div");
    strip.className = "back-strip";
    for (const other of tracks.filter((item) => item.artistSlug === track.artistSlug && item.id !== track.id).slice(0, 4)) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "back-strip-item";
      button.dataset.id = other.id;
      button.setAttribute("aria-label", `Spela ${other.title}`);
      const image = document.createElement("img");
      image.src = other.cover;
      image.alt = "";
      image.loading = "lazy";
      button.append(image);
      button.insertAdjacentHTML("beforeend", `<span>${PLAY_ICON}</span>`);
      strip.append(button);
    }
    const all = text("a", "back-all", artist ? `Alla ${artist.count} spår av ${artist.name}` : "Till artisten");
    all.href = artist?.href || track.href;
    card.append(strip, all);
    scroller.append(story, lyrics, info, card);

    chips.addEventListener("click", (event) => {
      const part = event.target.closest("[data-jump]")?.dataset.jump;
      const target = part && scroller.querySelector(`[data-part="${part}"]`);
      if (target) scroller.scrollTo({ top: target.offsetTop - 12, behavior: reducedMotion.matches ? "auto" : "smooth" });
    });
    // Covers on the back play their track; the back then follows it.
    strip.addEventListener("click", (event) => {
      const id = event.target.closest("[data-id]")?.dataset.id;
      const next = tracks.find((item) => item.id === id);
      if (next) start(next);
    });

    back.append(turn, scroller);
    // Phone sheet: a grip line shows it can be swiped down to close.
    if (page) back.insertAdjacentHTML("afterbegin", '<span class="back-grip" aria-hidden="true"></span>');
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
      tile.append(buildStory(current, false));
      tile.classList.add("turned");
    }
    tuck();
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
    document.body.classList.add("story-open");
    if (!wide.matches) showStory();
    else turnTile(openTile(), showStory);
  }

  function closeStory() {
    if (!storyOpen) return;
    storyOpen = false;
    document.body.classList.remove("story-open");
    if (!storyPage.hidden) {
      const finish = () => {
        storyPage.hidden = true;
        storyPage.getAnimations().forEach((animation) => animation.cancel());
        storyPage.replaceChildren();
        document.documentElement.classList.remove("story-page-open");
      };
      if (reducedMotion.matches) finish();
      else {
        // From wherever a swipe left it.
        const from = storyPage.firstElementChild ? getComputedStyle(storyPage.firstElementChild).transform : "none";
        storyPage.firstElementChild?.animate([{ transform: from === "none" ? "none" : from }, { transform: "translateY(100%)" }],
          { duration: 280, easing: "cubic-bezier(.22,.61,.36,1)", fill: "forwards" });
        storyPage.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 280, fill: "forwards" }).finished.then(finish);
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
  // Swipe the sheet down to close it: from anywhere on it, as long as its
  // text is scrolled to the top (otherwise the swipe scrolls the text).
  let swipe = null;
  storyPage.addEventListener("touchstart", (event) => {
    const sheet = event.target.closest(".back-page");
    if (!sheet || event.touches.length !== 1) return;
    swipe = { sheet, y: event.touches[0].clientY, x: event.touches[0].clientX, scroller: sheet.querySelector(".back-scroll"), active: false };
  }, { passive: true });
  storyPage.addEventListener("touchmove", (event) => {
    if (!swipe) return;
    const dy = event.touches[0].clientY - swipe.y;
    const dx = event.touches[0].clientX - swipe.x;
    if (!swipe.active) {
      if (swipe.scroller.scrollTop > 0 || dy < 0 || Math.abs(dx) > Math.abs(dy)) {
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
    if (event.key === "Escape") closeStory();
  });
  $(".player-now").addEventListener("click", (event) => {
    // The panel's title opens and closes the story, like on the artist pages;
    // it never leaves the page.
    event.preventDefault();
    if (!current || !(current.story || current.lyrics)) return;
    if (storyOpen) closeStory();
    else openStory();
  });

  // ---- playback ----------------------------------------------------------

  // Selects a track: it unfolds, and the panel shows it. `play` starts it.
  function start(track, play = true) {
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
    render(true);
    showEnergy(track);
    if ("mediaSession" in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title, artist: track.artist, artwork: [{ src: track.cover, sizes: "500x500", type: "image/jpeg" }]
      });
    }
    if (!play) {
      tuck();
      return;
    }
    audio.play().catch(() => syncState());
    setTimeout(() => { reveal(); tuck(); }, reducedMotion.matches ? 0 : 460);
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

  // A first click on a cover plays it and unfolds it; a second click on the
  // unfolded cover turns it over to its story. While a story is showing, a
  // click on another cover plays that one and shows its story instead.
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
      toggle(track);
      return;
    }
    if (event.target.closest(".back, a, button, input") || String(getSelection?.() || "")) return;
    if (current && track.id === current.id) {
      if (!storyOpen && (track.story || track.lyrics)) openStory();
      return;
    }
    start(track);
  });
  toggleButton.addEventListener("click", () => current && toggle(current));
  $(".player-prev").addEventListener("click", () => {
    if (audio.currentTime > 3 || !step(-1)) audio.currentTime = 0;
  });
  $(".player-next").addEventListener("click", () => step(1));
  // Both seek bars (the panel's and the open tile's) share one handler.
  document.addEventListener("input", (event) => {
    if (!event.target.matches(".player-seek, .tile .seek")) return;
    dragging = event.target;
    showProgress();
  });
  document.addEventListener("change", (event) => {
    if (!event.target.matches(".player-seek, .tile .seek")) return;
    if (Number.isFinite(audio.duration)) audio.currentTime = Number(event.target.value);
    dragging = null;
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
    frame = requestAnimationFrame(() => { render(); tuck(); });
  }).observe(root);
  addEventListener("scroll", tuck, { passive: true });
  // The page opens with the first cover unfolded and ready to play, so its
  // text and controls show what the page can do.
  start(order[0], false);
}

if (typeof document !== "undefined") boot();
