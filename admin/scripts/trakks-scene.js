// The Trakks assistant and the song's scene.
//
// Three slanted shards at the top right, the same as the app icon. They lie
// still until something plays; then they turn. A tap lays them as a ring in
// the middle of the page, with a way in and a way out, and after two seconds
// the scene opens: the cover in motion over the whole screen, in turn with the
// song's own pictures if it has any, with the lyrics
// line by line as they are sung, and the song's story told a phrase at a time
// where nobody sings. Closing the scene pauses the music.
//
// Inlined into the page together with trakks-mosaic.js, which starts it (see
// trakks-directory-page.js), so the top-level names here must not collide
// with the ones there.

const SHARD_COLOURS = ["#ff9d16", "#ffc061", "#c96a00"];
const INVITE_MS = 2000;
// How long the track's name stays before the scene is left to the picture.
// With other versions to choose from it stays longer when the track is new.
const REST_MS = 3400;
const REST_LINKED_MS = 7000;
// The pause between two phrases of the story, in seconds.
const PHRASE_GAP = 0.6;
const LONG_PHRASE = 100;
// A sung line stays until the next one, but when that is far off only for
// SUNG_HOLD seconds. The next line then shows SUNG_LEAD seconds before it
// begins. Less than SUNG_GAP seconds between is no gap.
const SUNG_HOLD = 7;
const SUNG_LEAD = 2;
const SUNG_GAP = 3;
// A line scrolls up, still dim, SUNG_ROLL seconds before it is sung, so that
// it only has to light up then. Between quick lines it has less time.
const SUNG_ROLL = 0.9;
// How long two pictures are seen side by side, with the time to get there.
const SPLIT_MS = 4600;
// Where each cut looks in the cover: x %, y %, zoom. No per-cover data, so it
// starts with the whole picture and then visits its parts.
const VIEWS = [[50, 50, 1], [78, 80, 1.6], [16, 24, 1.6], [42, 34, 1.4], [76, 18, 1.6], [36, 88, 1.6], [96, 54, 1.5]];
// How close a song's own picture is, and how much closer it comes, each time
// it is shown: whole at first, closing in on what matters in it, then close
// from the start.
const CLOSER = [{ zoom: 1, grow: 0.4 }, { zoom: 1.6, grow: 0.3 }, { zoom: 1.25, grow: 0.45 }];

/**
 * The story as phrases to show one at a time: its sentences, with a long one
 * divided at the clause nearest its middle.
 */
export function storyPhrases(story) {
  const sentences = String(story || "").replace(/\s+/g, " ").trim()
    .split(/(?<=[.!?…]["”’»)]?) (?=["“”‘«(¿¡–-]*\s?[\p{Lu}\d])/u).filter(Boolean);
  const divide = (text) => {
    if (text.length <= LONG_PHRASE) return [text];
    const breaks = [...text.matchAll(/[,;:] | [–—] /g)].map((match) => match.index + (match[0].startsWith(" ") ? 2 : 1))
      .filter((at) => at > text.length * 0.25 && at < text.length * 0.75);
    if (!breaks.length) return [text];
    const at = breaks.reduce((best, value) => Math.abs(value - text.length / 2) < Math.abs(best - text.length / 2) ? value : best);
    return [...divide(text.slice(0, at).trim()), ...divide(text.slice(at).trim())];
  };
  return sentences.flatMap(divide);
}

/** How long a phrase stays, in seconds: time to read it calmly. */
export const readingTime = (phrase) => 1.6 + phrase.split(" ").length * 0.3;

/**
 * Which phrase is told at `time` in the song, given the one told before
 * ({ index, from }). The story starts where the listener comes in, starts
 * over when the song does, and a seek tells the current phrase again.
 * `free` is how long nobody sings from now on: a phrase that does not fit
 * waits for the next gap, with `from` null.
 */
export function nextTelling(telling, time, phrases, free = Infinity) {
  if (!phrases.length || time < 0.8) return null;
  const tell = (index) => ({ index, from: index >= phrases.length || free >= readingTime(phrases[index]) ? time : null });
  if (!telling) return tell(0);
  if (telling.index >= phrases.length) return telling;
  if (telling.from === null) {
    const next = tell(telling.index);
    return next.from === null ? telling : next;
  }
  const end = telling.from + readingTime(phrases[telling.index]);
  if (time < telling.from - 0.3 || time > end + 2) return tell(telling.index);
  if (time > end + PHRASE_GAP) return tell(telling.index + 1);
  return time < end && free < end - time - 0.5 ? { index: telling.index, from: null } : telling;
}

/** The phrase to show, or null between phrases and when the story is told. */
export function phraseAt(telling, time, phrases) {
  const phrase = telling && telling.from !== null ? phrases[telling.index] : undefined;
  return phrase && time <= telling.from + readingTime(phrase) ? phrase : null;
}

/**
 * The sung lines with their times, or null when the two do not belong
 * together. The same lines as in the admin (admin/public/lyric-times.js):
 * no blank ones and no "[Verse 1]" headings.
 */
export function sungLines(lyrics, times) {
  const lines = String(lyrics || "").normalize("NFC").split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !/^\[.*\]$/.test(line));
  return lines.length && lines.length === times?.length ? lines.map((text, index) => ({ text, at: times[index] })) : null;
}

/**
 * What is sung at `time`: the `lines` to show, the one being sung (`now`) or
 * null, and `free`, the seconds left until the lyrics are back. It is 0 while
 * they are on the screen. A line keeps the next one below it, unless a gap
 * comes between.
 */
export function sungAt(lines, time, duration = Infinity) {
  const index = lines.findLastIndex(({ at }) => at <= time);
  const gapAfter = (k) => {
    const from = k < 0 ? 0 : lines[k].at + SUNG_HOLD;
    const until = k + 1 < lines.length ? lines[k + 1].at - SUNG_LEAD : duration;
    return until - from < SUNG_GAP ? null : { from, until };
  };
  const pair = (k) => lines.slice(k, gapAfter(k) ? k + 1 : k + 2);
  const line = lines[index] || null;
  const next = lines[index + 1] || null;
  const gap = gapAfter(index);
  if (gap && time >= gap.from) {
    return time < gap.until ? { lines: [], now: null, free: gap.until - time } : { lines: next ? pair(index + 1) : [], now: null, free: 0 };
  }
  if (!line) return { lines: pair(0), now: null, free: 0 };
  const rolls = !gap && next && time >= next.at - Math.min(SUNG_ROLL, (next.at - line.at) * 0.4);
  return rolls ? { lines: pair(index + 1), now: null, free: 0 } : { lines: pair(index), now: line, free: 0 };
}

/**
 * When the picture changes, in seconds: about every twelve, at the moment
 * near there where the music lifts the most.
 */
export function sceneCuts(duration, energy) {
  const cuts = [0];
  const rate = energy?.length && duration > 0 ? energy.length / duration : 0;
  for (let goal = 12; goal < duration - 5; goal += 12) {
    let cut = goal;
    let lift = 0;
    for (let i = Math.ceil((goal - 3) * rate); rate && i <= (goal + 3) * rate; i += 1) {
      const rise = (energy[i] || 0) - (energy[i - 1] || 0);
      if (rise > lift) {
        lift = rise;
        cut = i / rate;
      }
    }
    cuts.push(cut);
  }
  return cuts;
}

/**
 * What the picture at cut `index` shows: the cover first, then the song's own
 * pictures in order, over and over. With three or more of them the cover comes
 * back now and then, after two pictures and then after three, so that it is
 * never long gone. `image` is the number of the picture, or null for the
 * cover, with where to look and how close, and how much closer it comes while
 * it shows (`grow`). Each time round it is seen a little differently.
 */
export function sceneView(index, images = []) {
  const [length, covers] = images.length < 3 ? [images.length + 1, [0]] : [7, [0, 3]];
  const turn = index % length;
  const shown = Math.floor(index / length) * covers.length + covers.filter((at) => at < turn).length; // covers so far
  if (covers.includes(turn)) {
    const [x, y, zoom] = VIEWS[shown % VIEWS.length];
    return { image: null, x, y, zoom, grow: 0.22 };
  }
  const image = (index - shown) % images.length;
  const { x, y } = images[image];
  return { image, x, y, ...CLOSER[Math.floor((index - shown) / images.length) % CLOSER.length] };
}

/**
 * How the picture changes at each of the `cuts` (see sceneCuts): "sweep", one
 * slanted sweep; "split", the new picture stops halfway and the two are seen
 * side by side for a while; or "shards", three slanted strips, kept for the
 * few places where the music lifts the most. `under` is the side it comes
 * from. A song without pictures of its own is never split, since that would
 * show the cover beside itself. `seed` is the track's id, so a song always
 * looks the same.
 */
export function sceneMoves(cuts, duration, energy, images = [], seed = "") {
  const rate = energy?.length && duration > 0 ? energy.length / duration : 0;
  // How much louder the four seconds after a cut are than the four before.
  const level = (from) => {
    const part = [...energy.slice(Math.max(0, Math.round(from * rate)), Math.round((from + 4) * rate))];
    return part.reduce((sum, value) => sum + value, 0) / (part.length || 1);
  };
  const lift = (index) => (rate ? level(cuts[index]) - level(cuts[index] - 4) : 0);
  const shards = [];
  for (const index of cuts.map((_, k) => k).slice(2).sort((a, b) => lift(b) - lift(a))) {
    if (shards.length >= Math.min(3, Math.ceil(cuts.length / 7)) || lift(index) <= 0) break;
    if (shards.every((other) => Math.abs(other - index) > 2)) shards.push(index);
  }
  const hash = [...String(seed)].reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)) >>> 0, 7);
  let before = "sweep";
  return cuts.map((_, index) => {
    const kind = !index ? "sweep" : shards.includes(index) ? "shards" : images.length && before !== "split" ? "split" : "sweep";
    before = kind;
    return { kind, under: Boolean(index && (hash >>> (index % 13)) & 1) };
  });
}

/**
 * The size of a picture to fetch: the smallest that fills the screen
 * (`width` x `height` CSS pixels) when it is cropped to it. A very sharp
 * screen makes do with one and a half pixels a point, since the picture moves.
 */
export function pictureFor(set, width, height, ratio = 1, saveData = false) {
  const need = Math.min(ratio, 1.5);
  const fills = (entry) => entry.width >= width * need && entry.height >= height * need;
  return (saveData ? set[0] : set.find(fills) || set.at(-1)).url;
}

/**
 * The song's colour in the scene's waveform, from the dark cover colour the
 * playlist carries: the same hue made bright. A grey cover gives a grey.
 */
export function songColour(colour) {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(colour || "");
  if (!hex) return SHARD_COLOURS[0];
  const [r, g, b] = hex.slice(1).map((part) => parseInt(part, 16) / 255);
  const high = Math.max(r, g, b);
  const spread = high - Math.min(r, g, b);
  const turn = !spread ? 0 : high === r ? (g - b) / spread : high === g ? 2 + (b - r) / spread : 4 + (r - g) / spread;
  const hue = Math.round((turn * 60 + 360) % 360);
  if (!high || spread / high < 0.2) return `hsl(${hue}, 14%, 70%)`;
  return `hsl(${hue}, 96%, 70%)`;
}

/**
 * Starts the assistant. `host` is what the mosaic lends it: the audio, the
 * chosen track, its energy curve, cover and lyrics, play/pause and skipping, the
 * progress display, the icons and the page's language. `previous` is the
 * player's button, which first goes back to the start of the track; `skip`
 * always changes track, and says whether there was one to change to;
 * `neighbour` is the track it would change to, if there is one. `linkedTracks`
 * gives the track's original, versions and remixes, and `choose` plays one.
 */
export function startScene({ audio, say, icons, getTrack, getEnergy, getCover, getLyrics, toggle, previous, skip, neighbour, linkedTracks, choose, onPlayFail, onChange }) {
  const assistant = document.getElementById("assistant");
  const ask = document.getElementById("scene-ask");
  const yes = ask.querySelector(".scene-yes");
  const no = ask.querySelector(".scene-no");
  const scene = document.getElementById("scene");
  const part = (name) => scene.querySelector(`.scene-${name}`);
  const [shots, dim, words, title, artist, linked, play] = ["shots", "dim", "text", "title", "artist", "linked", "play"].map(part);
  const behind = [...document.body.children].filter((node) => !["SCRIPT", "STYLE"].includes(node.tagName) && ![assistant, ask, scene].includes(node));
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let at = "corner"; // the assistant: corner, mid (the invitation) or scene
  let begun = false; // something has played
  let leaving = false;
  let shownTrack = null;
  let phrases = [];
  let telling = null;
  let shown = []; // the phrase, or the sung line and the next
  let singer = null; // the track that `lines` are for
  let lines = null;
  let fetching = false; // its lyrics are on their way
  let cuts = [0];
  let moves = [{ kind: "sweep", under: false }];
  let cut = -1;
  let opening = 0;
  let idleTimer = 0;
  let fresh = true; // the track's name has not yet faded since it began
  let glow = 0;
  let slide = null; // the way to the next track: { way: 1 or -1, from: px }
  let peek = null; // the picture a swipe pulls in: { track, way, shot }

  // ---- the shards --------------------------------------------------------
  // Every frame sets where they are from the turn, the size and the place.
  // When the shape changes (to the cross and back) the distance to the new
  // shape fades out, so nothing lags or jumps. The frames stop when nothing
  // moves: the shards lie still until something plays, and when it is paused.
  const SHAPE = ["x", "y", "r", "sx", "sy", "o"];
  const pieces = [...assistant.children].map((element, k) => {
    return { element, x: 0, y: 0, r: 0, sx: 0, sy: 0, o: 0, off: null };
  });
  let turn = 0;
  let amp = 0; // 0 at rest, 1 while playing
  let last = 0;
  let cx = 0;
  let cy = 0;
  let big = 1;
  let ring = 13;
  let kind = "ring";
  let frame = 0;
  const near = (from, to, share) => Math.abs(to - from) < 0.0005 ? to : from + (to - from) * share;
  const zoom = () => Math.min(innerWidth / 108, innerHeight / 114, 4.6);
  const middle = () => [assistant.offsetLeft + assistant.offsetWidth / 2, assistant.offsetTop + assistant.offsetHeight / 2];

  // While the song plays the shards are larger and move in a little, clear of
  // the screen's edges.
  function inward(share) {
    const reach = 24 * 1.5 * assistant.offsetWidth / 52 + 5;
    const [x, y] = middle();
    return [share * Math.min(0, innerWidth - reach - x), share * Math.max(0, reach - y)];
  }

  function shape(now) {
    const still = motion.matches;
    const passed = Math.min(50, Math.max(0, now - last));
    last = now;
    const mid = at === "mid";
    const share = 1 - Math.exp(-passed / (mid ? 95 : 80));
    amp = near(amp, audio.paused ? 0 : 1, 1 - Math.exp(-passed / 450));
    if (!begun && !mid) turn = still ? 0 : near(turn, Math.round(turn / 360) * 360, share);
    else turn += passed / 1000 * (still ? 0 : mid ? 26 : amp * 38);
    const base = assistant.offsetWidth / 52;
    const size = base * (1 + (mid ? 0 : 0.5 * amp));
    const cross = at === "scene" && !scene.classList.contains("idle");
    const changed = kind !== (cross ? "cross" : "ring");
    kind = cross ? "cross" : "ring";
    const [x, y] = middle();
    const [tx, ty] = mid ? [innerWidth / 2 - x, innerHeight * 0.45 - y] : inward(amp);
    const glide = still ? 1 : share;
    ring = near(ring, mid ? 36 : 13, glide);
    cx = near(cx, tx, glide);
    cy = near(cy, ty, glide);
    big = near(big, mid ? zoom() / base : 1, glide);
    assistant.style.transform = `translate(${cx.toFixed(2)}px,${cy.toFixed(2)}px) scale(${big.toFixed(4)})`;
    let moving = mid || !audio.paused || amp > 0 || cx !== tx || cy !== ty || big !== 1 || ring !== 13 || (!begun && turn % 360 !== 0);
    pieces.forEach((piece, k) => {
      const angle = turn + k * 120;
      const radians = angle * Math.PI / 180;
      const distance = ring * size;
      const grown = size * (1 + (ring - 13) * 0.0284);
      const goal = cross
        ? { x: 0, y: 0, r: [42, -50, 0][k], sx: k < 2 ? 0.048 * base : 0, sy: k < 2 ? 0.184 * base : 0, o: k < 2 ? 1 : 0 }
        : { x: Math.sin(radians) * distance, y: -Math.cos(radians) * distance, r: angle + 58, sx: 0.118 * grown, sy: 0.132 * grown, o: 1 };
      if (changed && !still) {
        piece.off = {};
        for (const key of SHAPE) piece.off[key] = piece[key] - goal[key];
        piece.off.r = ((piece.off.r % 360) + 540) % 360 - 180;
      }
      let left = 0;
      for (const key of SHAPE) {
        const off = piece.off ? piece.off[key] *= 1 - share : 0;
        piece[key] = goal[key] + off;
        left += Math.abs(off);
      }
      if (left < 0.01) piece.off = null;
      else moving = true;
      const { style } = piece.element;
      style.transform = `translate(${piece.x.toFixed(3)}px,${piece.y.toFixed(3)}px) rotate(${piece.r.toFixed(3)}deg) scale(${piece.sx.toFixed(4)},${piece.sy.toFixed(4)})`;
      style.opacity = piece.o.toFixed(2);
      style.setProperty("--c", cross ? "#f8f5ef" : SHARD_COLOURS[k]);
    });
    return moving;
  }

  function step(now) {
    frame = 0;
    const moving = shape(now);
    if (!scene.hidden) draw();
    if (moving) move();
  }
  function move() {
    if (!frame) frame = requestAnimationFrame(step);
  }

  // ---- the invitation ----------------------------------------------------

  function lock(on) {
    for (const node of behind) node.inert = on;
    document.documentElement.classList.toggle("scene-open", on);
    if (!on) onChange();
  }

  function name() {
    const label = at === "corner" ? say("Öppna låtens scen", "Open the song's scene")
      : at === "mid" ? say("Öppna scenen", "Open the scene")
        : scene.classList.contains("idle") ? say("Visa kontrollerna", "Show the controls") : say("Stäng scenen", "Close the scene");
    assistant.setAttribute("aria-label", label);
  }

  function placeInvitation() {
    const [x, y] = middle();
    const [inX, inY] = inward(audio.paused ? 0 : 1);
    no.style.left = `${x + inX}px`;
    no.style.top = `${y + inY}px`;
    no.style.setProperty("--base", assistant.offsetWidth / 52);
    ask.style.setProperty("--ring", `${Math.round(zoom() * 49)}px`);
  }

  function invite() {
    if (leaving || !getTrack()) return;
    at = "mid";
    // Safari only lets a tap start sound. A start and stop here, within the
    // tap, keeps that right for when the scene opens by itself.
    if (audio.paused) {
      audio.play().catch(() => {});
      audio.pause();
    }
    takeTrack();
    assistant.classList.add("mid");
    placeInvitation();
    yes.setAttribute("aria-label", say(`Följ med in i ${getTrack().title}. Öppnas av sig själv om två sekunder`,
      `Step inside ${getTrack().title}. Opens by itself in two seconds`));
    ask.classList.add("on");
    ask.inert = false;
    lock(true);
    name();
    yes.focus({ preventScroll: true });
    opening = setTimeout(enter, INVITE_MS);
    move();
  }

  function endInvitation() {
    clearTimeout(opening);
    ask.classList.remove("on");
    ask.inert = true;
    assistant.classList.remove("mid");
  }

  function cancel() {
    if (at !== "mid") return;
    endInvitation();
    at = "corner";
    lock(false);
    name();
    assistant.focus({ preventScroll: true });
    move();
  }

  // ---- in and out --------------------------------------------------------

  const sliver = (x, y, w, h) => `polygon(${x - w * 0.3}px ${y - h * 0.42}px,${x + w * 0.5}px ${y - h * 0.5}px,${x + w * 0.3}px ${y + h * 0.42}px,${x - w * 0.5}px ${y + h * 0.5}px)`;
  const whole = () => `polygon(0px 0px,${innerWidth}px 0px,${innerWidth}px ${innerHeight}px,0px ${innerHeight}px)`;
  const center = (box) => [box.x + box.width / 2, box.y + box.height / 2];

  function enter() {
    if (at !== "mid") return;
    const boxes = pieces.map(({ element }) => element.getBoundingClientRect());
    const [x, y] = center(assistant.getBoundingClientRect());
    endInvitation();
    at = "scene";
    assistant.classList.add("over");
    if (audio.paused) audio.play().catch(() => { onPlayFail(); sync(); });
    scene.hidden = false;
    scene.style.transform = "";
    fresh = true;
    telling = null;
    shown = [];
    words.replaceChildren();
    scene.classList.remove("tells", "sings", "controls");
    cut = -1;
    shots.replaceChildren();
    keepAwake();
    sync();
    onChange();
    move();
    assistant.focus({ preventScroll: true });
    // The browser's back button closes the scene. The page then stays where it
    // is: if the next track has begun meanwhile, it has moved to that cover.
    history.scrollRestoration = "manual";
    history.pushState({ ...history.state, scene: true }, "");
    if (motion.matches) return;
    scene.animate([{ clipPath: sliver(x, y, 60, 96) }, { clipPath: whole() }], { duration: 620, easing: "cubic-bezier(.6,0,.15,1)" });
    const burst = document.createElement("div");
    burst.className = "scene-burst";
    document.body.append(burst);
    const flights = boxes.map((box, k) => {
      const shard = document.createElement("i");
      const [left, top] = center(box);
      shard.style.cssText = `left:${left - 10}px;top:${top - 16}px;--c:${SHARD_COLOURS[k]}`;
      burst.append(shard);
      const way = Math.atan2(top - y, left - x);
      const size = box.width / 30;
      const turned = pieces[k].r;
      return shard.animate([{ transform: `rotate(${turned}deg) scale(${size})`, opacity: 1 },
        { transform: `translate(${Math.cos(way) * innerWidth * 0.5}px,${Math.sin(way) * innerHeight * 0.45}px) rotate(${turned + 30}deg) scale(${size * 5})`, opacity: 0 }],
      { duration: 640, easing: "cubic-bezier(.5,0,.3,1)" }).finished;
    });
    Promise.allSettled(flights).then(() => burst.remove());
  }

  function leave(fromHistory = false) {
    if (at !== "scene" || leaving) return;
    leaving = true;
    at = "corner";
    audio.pause();
    clearTimeout(idleTimer);
    scene.classList.remove("idle", "controls");
    assistant.classList.remove("quiet");
    name();
    keepAwake();
    move();
    if (!fromHistory && history.state?.scene) history.back();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      leaving = false;
      scene.hidden = true;
      scene.getAnimations().forEach((animation) => animation.cancel());
      scene.style.transform = "";
      letGo();
      shots.replaceChildren();
      assistant.classList.remove("over");
      lock(false);
      assistant.focus({ preventScroll: true });
    };
    if (motion.matches) {
      finish();
      return;
    }
    const [x, y] = center(assistant.getBoundingClientRect());
    const pulled = new DOMMatrixReadOnly(getComputedStyle(scene).transform).m42;
    scene.animate([{ clipPath: whole(), opacity: 1 }, { clipPath: sliver(x, y - pulled, 44, 70), opacity: 1, offset: 0.9 }, { clipPath: sliver(x, y - pulled, 18, 30), opacity: 0 }],
      { duration: 480, easing: "cubic-bezier(.5,0,.2,1)", fill: "forwards" }).finished.then(finish, finish);
    // In a tab that is not being drawn the animation never ends.
    setTimeout(finish, 700);
  }
  addEventListener("popstate", () => {
    history.scrollRestoration = "auto";
    leave(true);
  });

  // The screen stays lit while the scene is open. The browser lets go of the
  // lock when the page is hidden, so it is asked for again.
  let awake = null;
  async function keepAwake() {
    const wanted = () => at === "scene" && !document.hidden;
    try {
      if (wanted() && (!awake || awake.released)) awake = await navigator.wakeLock?.request("screen");
      if (!wanted()) {
        await awake?.release();
        awake = null;
      }
    } catch {}
  }
  document.addEventListener("visibilitychange", keepAwake);

  // ---- the scene ---------------------------------------------------------

  // Takes over the chosen track: its colours, pictures and story.
  function takeTrack() {
    const track = getTrack();
    if (!track) return;
    if (at !== "corner") scene.style.setProperty("--cover", `url("${getCover(track)}")`);
    scene.style.setProperty("--cover-color", track.color || "#26222d");
    scene.querySelector(".wave").dataset.colour = songColour(track.color);
    title.textContent = track.title;
    artist.textContent = track.artist;
    if (shownTrack !== track) {
      shownTrack = track;
      phrases = storyPhrases(track.story);
      telling = null;
      cut = -1;
      fresh = true;
      linked.replaceChildren(...linkedTracks(track).map((entry) => linkedButton(entry)));
    }
    if (at !== "corner") takeLyrics(track);
    takeEnergy();
    move();
  }

  // Another version of the song, or its remix or original. A tap plays it,
  // and the scene goes on with it.
  function linkedButton({ track, label }) {
    const button = document.createElement("button");
    const picture = document.createElement("img");
    const text = document.createElement("span");
    const [what, which] = [document.createElement("small"), document.createElement("b")];
    button.type = "button";
    button.setAttribute("aria-label", `${label}: ${say(`Spela ${track.title}`, `Play ${track.title}`)}`);
    picture.src = getCover(track);
    picture.alt = "";
    picture.loading = "lazy";
    what.textContent = label;
    which.textContent = track.title;
    text.append(what, which);
    button.append(picture, text);
    button.insertAdjacentHTML("beforeend", `<i aria-hidden="true">${icons.play}</i>`);
    button.addEventListener("click", () => {
      // The button goes with its track, so the focus moves on first.
      assistant.focus({ preventScroll: true });
      change(1, () => choose(track));
      scene.classList.remove("controls");
      wake();
    });
    return button;
  }

  function takeLyrics(track) {
    if (singer === track) return;
    singer = track;
    lines = null;
    fetching = Boolean(track.lyricTimes);
    if (!fetching) return;
    getLyrics(track).then((text) => {
      if (singer !== track) return;
      fetching = false;
      lines = sungLines(text, track.lyricTimes);
      move();
    });
  }

  function takeEnergy() {
    const track = getTrack();
    const duration = audio.duration || track?.duration || 0;
    cuts = sceneCuts(duration, getEnergy());
    moves = sceneMoves(cuts, duration, getEnergy(), track?.images, track?.id);
  }

  // The song's own pictures are fetched one ahead, and only while the scene is
  // open. One that has not come in time, or is gone, gives way to the cover.
  const pictures = new Map(); // address: whether it has come
  const pictureOf = (track, image) => pictureFor(track.images[image].set, innerWidth, innerHeight, devicePixelRatio, navigator.connection?.saveData);
  function fetchPicture(track, index) {
    const { image } = sceneView(index, track.images);
    if (image === null) return;
    const url = pictureOf(track, image);
    if (pictures.has(url)) return;
    pictures.set(url, false);
    const picture = new Image();
    picture.src = url;
    picture.decode().then(() => pictures.set(url, true), () => pictures.delete(url));
  }

  function makeShot(track, index) {
    let { image, x, y, zoom: s, grow } = sceneView(index, track.images);
    const own = image === null ? null : pictureOf(track, image);
    if (own && !pictures.get(own)) [x, y, s, grow] = [...VIEWS[index % VIEWS.length], 0.22];
    const shot = document.createElement("div");
    const picture = document.createElement("i");
    shot.className = "scene-shot";
    shot.dataset.image = own && pictures.get(own) ? image : "cover";
    // The small cover, which the page has already, shows until the large one
    // has come.
    picture.style.backgroundImage = own && pictures.get(own) ? `url("${own}")`
      : `url("${track.coverSet?.at(-1)?.url || track.cover}"), url("${getCover(track)}")`;
    for (const [key, value] of [["--x", `${x}%`], ["--y", `${y}%`], ["--s", s], ["--grow", grow], ["--dx", index % 2 ? "-2%" : "2%"], ...halves(x, y)]) picture.style.setProperty(key, value);
    shot.append(picture);
    return shot;
  }

  // What matters in a picture is x and y percent into it, on the stage too.
  // In its half it moves towards the middle of that half, but never so far
  // that the picture ends inside it.
  function halves(x, y) {
    const first = (value) => Math.max(-40, Math.min(0, 33 - value));
    const last = (value) => Math.min(40, Math.max(0, 73 - value));
    return [["--first-half", `0 ${first(y)}%`], ["--last-half", `0 ${last(y)}%`],
      ["--left-half", `${first(x)}% 0`], ["--right-half", `${last(x)}% 0`]];
  }

  // Only a change that comes with the music is more than a sweep, not one
  // after a seek or a change of track.
  function moveAt(index, shot, before) {
    const move = moves[index] || moves[0];
    const played = index === cut + 1 && audio.currentTime - cuts[index] < 1.5;
    if (motion.matches || !index || !played || !before.length) return { kind: "sweep", under: false };
    if (move.kind === "split" && before.at(-1).dataset.image === shot.dataset.image) return { ...move, kind: "sweep" };
    return move;
  }

  function splitIn(shot, before) {
    const old = before.at(-1);
    shot.classList.add("split");
    old.classList.remove("split");
    // The one before gives way towards the other side.
    old.classList.toggle("under", shot.classList.contains("under"));
    old.classList.add("yields");
    setTimeout(() => shot.classList.remove("split"), SPLIT_MS);
  }

  function shardsIn(shot) {
    const picture = shot.firstElementChild;
    const strips = [picture, picture.cloneNode(), picture.cloneNode()].map((part) => {
      const strip = document.createElement("b");
      strip.append(part);
      return strip;
    });
    shot.replaceChildren(...strips);
    shot.classList.add("shards");
    // Then it is one picture again. The class stays: without it the sweep
    // would start.
    setTimeout(() => strips.slice(1).forEach((strip) => strip.remove()), 1200);
  }

  function showShot(index) {
    const track = getTrack();
    fetchPicture(track, index + 1);
    const pulled = !index && peek?.track === track ? peek.shot : null;
    const shot = pulled || makeShot(track, index);
    const before = [...shots.children].filter((node) => node !== shot && node !== peek?.shot);
    if (pulled) {
      peek = null;
      shot.style.translate = "";
    }
    const { kind, under } = moveAt(index, shot, before);
    cut = index;
    shot.classList.toggle("under", under);
    if (kind === "split") splitIn(shot, before);
    if (kind === "shards") shardsIn(shot);
    if (!shot.isConnected) shots.append(shot);
    if (slide) slideIn(shot, before);
    setTimeout(() => before.forEach((node) => node.remove()), kind === "split" ? SPLIT_MS + 1200 : 1200);
  }

  // While a swipe goes on, the cover it leads to lies beside this one.
  function pull(way) {
    const track = neighbour(way);
    if (track && peek?.track === track && peek.way === way) return;
    letGo();
    if (!track) return;
    const shot = makeShot(track, 0);
    shot.style.animation = "none";
    shot.style.translate = `${way * 100}%`;
    shots.append(shot);
    peek = { track, way, shot };
  }
  function letGo() {
    peek?.shot.remove();
    peek = null;
  }

  // The next track's picture pushes the last one out, the way of the finger.
  function slideIn(shot, before) {
    const { way, from } = slide;
    slide = null;
    if (motion.matches) return;
    const timing = { duration: 380, easing: "cubic-bezier(.2,.8,.2,1)", fill: "forwards" };
    shot.style.animation = "none";
    shot.animate([{ translate: `${way * innerWidth + from}px` }, { translate: "0px" }], { ...timing, fill: "none" });
    for (const node of before) node.animate([{ translate: `${from}px` }, { translate: `${-way * innerWidth}px` }], timing);
  }

  // Changes track with `action`. False if it stays on the same one.
  function change(way, action, from = 0) {
    const track = getTrack();
    slide = { way, from };
    action();
    if (getTrack() !== track) return true;
    slide = null;
    return false;
  }

  function draw() {
    const time = audio.currentTime;
    const index = Math.max(0, cuts.findLastIndex((from) => from <= time));
    if (index !== cut) showShot(index);
    const energy = getEnergy();
    const length = audio.duration || getTrack()?.duration || 0;
    const loud = energy?.length && length && !audio.paused ? energy[Math.min(energy.length - 1, Math.floor(time / length * energy.length))] / 255 : 0;
    glow += (loud - glow) * 0.12;
    dim.style.opacity = (0.26 * (1 - glow)).toFixed(3);
    const sung = lines && sungAt(lines, time, length || Infinity);
    const free = sung ? sung.free : fetching ? 0 : Infinity;
    telling = nextTelling(telling, time, phrases, free);
    if (sung?.lines.length) {
      lay("sings");
      sing(sung.lines, sung.now);
      return;
    }
    // Between two phrases the picture keeps its place, and so it does from one
    // track to the next and in a short wait for the lyrics. Otherwise it takes
    // the whole screen when nothing is told or sung.
    if (telling && telling.from !== null && telling.index < phrases.length) lay("tells");
    else if ((telling || !phrases.length) && free >= SUNG_GAP) lay("");
    tell(phraseAt(telling, time, phrases));
  }

  // Story and lyrics lean opposite ways, and the picture's edge with them.
  function lay(way) {
    scene.classList.toggle("tells", way === "tells");
    scene.classList.toggle("sings", way === "sings");
  }

  function tell(phrase) {
    if (shown.length === (phrase ? 1 : 0) && shown[0] === (phrase || undefined)) return;
    shown = phrase ? [phrase] : [];
    const line = document.createElement("p");
    line.textContent = phrase || "";
    line.classList.toggle("long", (phrase?.length || 0) > 75);
    words.replaceChildren(...(phrase ? [line] : []));
  }

  // The line being sung, with the next one dim below it. Just before the next
  // one begins both scroll up, and when it begins it only lights up.
  function sing(wanted, now) {
    if (wanted.length !== shown.length || wanted.some((entry, k) => entry !== shown[k])) scroll(wanted);
    wanted.forEach((entry, k) => words.children[k].classList.toggle("now", entry === now));
  }

  function scroll(wanted) {
    const before = new Map(shown.map((entry, k) => [entry, words.children[k]]));
    const tops = new Map([...before].map(([entry, node]) => [entry, node.offsetTop]));
    const stays = wanted.find((entry) => before.has(entry));
    const nodes = wanted.map((entry) => {
      if (before.has(entry)) return before.get(entry);
      const node = document.createElement("p");
      node.textContent = entry.text;
      node.className = entry.text.length > 44 ? "sung long" : "sung";
      return node;
    });
    shown = wanted;
    const left = [...before].filter(([entry]) => !wanted.includes(entry));
    for (const [, node] of left) node.remove();
    // A line that stays is left where it is, or it would fade in again.
    nodes.forEach((node, k) => { if (words.children[k] !== node) words.insertBefore(node, words.children[k] || null); });
    if (motion.matches || !stays) {
      for (const node of [...words.children].slice(nodes.length)) node.remove();
      return;
    }
    const by = tops.get(stays) - before.get(stays).offsetTop;
    const move = { duration: 650, easing: "cubic-bezier(.4,0,.2,1)" };
    for (const node of nodes) node.animate([{ translate: `0 ${by}px` }, { translate: "0 0" }], move);
    // The line before goes on up and fades. It is still being sung.
    for (const [entry, node] of left) {
      const opacity = node.classList.contains("now") ? 1 : 0.45;
      node.classList.add("gone");
      node.style.top = `${tops.get(entry) - by}px`;
      words.append(node);
      node.animate([{ translate: `0 ${by}px`, opacity }, { translate: "0 0", opacity: 0 }], move).onfinish = () => node.remove();
    }
  }

  function rest() {
    if (at !== "scene") return;
    fresh = false;
    scene.classList.add("idle");
    scene.classList.remove("controls");
    assistant.classList.add("quiet");
    name();
    move();
  }

  // The scene opens with only the track's name and the way out; the controls
  // in the middle come with a tap, the mouse or a key, and when it is paused,
  // but not in the moment between one track and the next.
  function wake(controls = false) {
    clearTimeout(idleTimer);
    scene.classList.remove("idle");
    if (at === "scene" && (controls || (audio.paused && !audio.ended))) scene.classList.add("controls");
    assistant.classList.remove("quiet");
    if (at === "scene" && !audio.paused) idleTimer = setTimeout(rest, fresh && linked.childElementCount ? REST_LINKED_MS : REST_MS);
    name();
    move();
  }

  function sync() {
    play.innerHTML = audio.paused ? icons.play : icons.pause;
    play.setAttribute("aria-label", audio.paused ? say("Spela", "Play") : say("Pausa", "Pause"));
    if (at === "scene") wake();
    move();
  }

  // A play that was stopped at once (see invite) has not begun anything.
  audio.addEventListener("play", () => {
    if (!audio.paused) {
      begun = true;
      takeTrack();
    }
    sync();
  });
  audio.addEventListener("pause", sync);
  // The mosaic has by now gone on to the next track, unless this was the last.
  audio.addEventListener("ended", () => { if (audio.ended) wake(true); });
  audio.addEventListener("durationchange", takeEnergy);
  audio.addEventListener("seeked", move);

  // ---- taps, drags and keys ----------------------------------------------

  // The first tap in a resting scene only shows the controls.
  let rested = false;
  const resting = () => at === "scene" && scene.classList.contains("idle");
  assistant.addEventListener("pointerdown", () => { rested = resting(); });
  assistant.addEventListener("keydown", (event) => { if (event.key === "Enter") rested = resting(); });
  assistant.addEventListener("pointermove", (event) => { if (at === "scene" && event.pointerType === "mouse") wake(true); });
  assistant.addEventListener("click", () => {
    if (at === "corner") invite();
    else if (at === "mid") enter();
    else if (rested) {
      rested = false;
      wake(true);
    } else leave();
  });
  yes.addEventListener("click", enter);
  no.addEventListener("click", cancel);
  ask.addEventListener("click", (event) => { if (event.target === ask) cancel(); });
  play.addEventListener("click", toggle);
  part("prev").addEventListener("click", () => {
    change(-1, previous);
    wake(true);
  });
  part("next").addEventListener("click", () => {
    change(1, () => skip(1));
    wake(true);
  });
  scene.addEventListener("focusin", () => wake(true));
  scene.addEventListener("input", () => wake(true));

  // Pull the scene down to close it, or to the side to change track; a tap
  // shows or hides the controls. The first few pixels decide which way.
  let drag = null;
  scene.addEventListener("pointerdown", (event) => {
    if (drag || at !== "scene" || event.target.closest("button, input")) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, way: null, by: 0 };
    scene.setPointerCapture(event.pointerId);
  });
  scene.addEventListener("pointermove", (event) => {
    if (drag?.id === event.pointerId) {
      const [x, y] = [event.clientX - drag.x, event.clientY - drag.y];
      if (!drag.way && Math.hypot(x, y) > 8) drag.way = Math.abs(x) > Math.abs(y) ? "side" : "down";
      if (drag.way === "side") {
        if (x) pull(-Math.sign(x));
        // Past the first or the last track the cover only gives a little.
        drag.by = peek ? x : x * 0.3;
        shots.style.translate = words.style.translate = `${drag.by}px`;
      } else if (drag.way) {
        drag.by = Math.max(0, y);
        scene.style.transform = `translateY(${drag.by * 0.8}px)`;
      }
    } else if (event.pointerType === "mouse") wake(true);
  });
  const drop = (event) => {
    if (drag?.id !== event.pointerId) return;
    const { by, way } = drag;
    drag = null;
    const done = event.type === "pointerup";
    const back = { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" };
    if (way === "side") {
      shots.style.translate = words.style.translate = "";
      if (done && Math.abs(by) > Math.min(80, innerWidth * 0.2) && change(-Math.sign(by), () => skip(-Math.sign(by)), by)) return;
      if (!motion.matches) for (const node of [shots, words]) node.animate([{ translate: `${by}px` }, { translate: "0px" }], back);
      setTimeout(() => { if (!drag) letGo(); }, 300);
    } else if (way && by > 110 && done) leave();
    else if (way) {
      const from = scene.style.transform;
      scene.style.transform = "";
      if (!motion.matches) scene.animate([{ transform: from }, { transform: "none" }], back);
    } else if (!done) return;
    // With a mouse the controls came as it moved, so a click keeps them.
    else if (!scene.classList.contains("controls") || audio.paused || event.pointerType === "mouse") wake(true);
    else {
      clearTimeout(idleTimer);
      rest();
    }
  };
  scene.addEventListener("pointerup", drop);
  scene.addEventListener("pointercancel", drop);
  addEventListener("keydown", (event) => {
    if (at !== "scene") return;
    const button = event.target.closest?.("button");
    if (event.code === "Space" && (!button || button === assistant)) {
      event.preventDefault();
      if (!event.repeat) toggle();
    }
    if (event.key !== "Escape") wake(true);
  });
  addEventListener("resize", () => {
    placeInvitation();
    move();
  });

  ask.inert = true;
  assistant.hidden = false;
  name();
  sync();

  return {
    /** Whether the invitation or the scene covers the page. */
    isOpen: () => at !== "corner" || leaving,
    /** Escape: closes the invitation or the scene. False if neither is open. */
    escape() {
      if (at === "corner") return leaving;
      if (at === "mid") cancel();
      else leave();
      return true;
    },
    /** The mosaic has chosen another track, or its energy curve has come. */
    trackChanged: takeTrack
  };
}
