// The times of the lyrics' lines (AND-174): the rules, shared with the
// server, and the view in the admin's Lyrics tab where they are corrected
// by ear. The times are kept as {audio, approved, lines: [{text, at,
// unsure}]}: `at` is in seconds, or null for a line without a time;
// `unsure` marks a time nobody has checked; `adjusted`, left out when it is
// not so, one that was set by hand; `audio` is the key of the file the times
// were made for. `videoOffset`, left out when it is 0, is how many
// seconds into the song's video the song begins.

export const MAX_LINES = 500;
const MAX_SECONDS = 6 * 3600;
export const STEP_SECONDS = 5;
const NUDGE_SECONDS = 0.1;
const MAX_OFFSET_SECONDS = 3600;
// How long a subtitle stays when the next line is far off.
const SUBTITLE_SECONDS = 7;

// The lines that are sung: no blank lines and no "[Verse 1]" headings.
export function lyricLines(lyrics) {
  return String(lyrics || "").normalize("NFC").split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !/^\[.*\]$/.test(line));
}

const round = (seconds) => Math.round(seconds * 100) / 100;
const adjustedMark = (line) => (line.adjusted === true ? { adjusted: true } : {});
const sameText = (text) => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// Gives the lyrics' lines the times of an earlier version: a line that is
// still there keeps its time. Where as many lines were replaced as taken
// away they were reworded, and keep the time but have to be checked again.
export function mergeTimes(lyrics, earlier = []) {
  const lines = lyricLines(lyrics);
  const a = lines.map(sameText);
  const b = earlier.map((line) => sameText(line.text));
  const common = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const merged = lines.map((text) => ({ text, at: null, unsure: false }));
  let i = 0;
  let j = 0;
  let gapI = 0;
  let gapJ = 0;
  const reworded = () => {
    if (i - gapI !== j - gapJ) return;
    for (let k = 0; k < i - gapI; k++) {
      const { at } = earlier[gapJ + k];
      merged[gapI + k] = { text: lines[gapI + k], at, unsure: at !== null, ...adjustedMark(earlier[gapJ + k]) };
    }
  };
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      reworded();
      merged[i] = { text: lines[i], at: earlier[j].at, unsure: earlier[j].unsure === true, ...adjustedMark(earlier[j]) };
      i++; j++;
      gapI = i; gapJ = j;
    } else if (common[i + 1][j] >= common[i][j + 1]) i++;
    else j++;
  }
  i = a.length;
  j = b.length;
  reworded();
  return merged;
}

// The indexes of the lines whose time is not after the line before.
export function outOfOrder(lines) {
  const wrong = [];
  let last = -1;
  lines.forEach(({ at }, index) => {
    if (at === null) return;
    if (at <= last) wrong.push(index);
    last = at;
  });
  return wrong;
}

// The line being sung at `seconds`: the last one that has begun, or -1.
export function lineAt(lines, seconds) {
  let found = -1;
  lines.forEach(({ at }, index) => {
    if (at !== null && at <= seconds && (found < 0 || at >= lines[found].at)) found = index;
  });
  return found;
}

export const canApprove = (lines) =>
  lines.length > 0 && lines.every(({ at }) => at !== null) && !outOfOrder(lines).length;

// Throws on anything but well-formed times; null removes them.
export function validateLyricTimes(input) {
  if (input === null) return null;
  const fail = () => { throw new Error("Ogiltiga texttider."); };
  if (typeof input !== "object" || !Array.isArray(input.lines) || input.lines.length > MAX_LINES) fail();
  const lines = input.lines.map((line) => {
    if (typeof line?.text !== "string" || !line.text.trim() || line.text.length > 1000) fail();
    const at = line.at ?? null;
    if (at !== null && !(typeof at === "number" && at >= 0 && at <= MAX_SECONDS)) fail();
    return { text: line.text.normalize("NFC").trim(), at: at === null ? null : round(at), unsure: at !== null && line.unsure === true, ...(at !== null && adjustedMark(line)) };
  });
  const audio = input.audio ?? null;
  if (audio !== null && (typeof audio !== "string" || audio.length > 500)) fail();
  const approved = input.approved === true;
  if (approved && !canApprove(lines)) throw new Error("Alla rader behöver en tid, i rätt ordning, innan tiderna kan godkännas.");
  const offset = input.videoOffset ?? 0;
  if (typeof offset !== "number" || !(Math.abs(offset) <= MAX_OFFSET_SECONDS)) throw new Error("Ogiltig förskjutning.");
  return { audio, approved, lines, ...(round(offset) && { videoOffset: round(offset) }) };
}

// Whether the times are for these lyrics, line by line.
export function timesMatchLyrics(times, lyrics) {
  const lines = lyricLines(lyrics);
  return times.lines.length === lines.length && times.lines.every(({ text }, index) => text === lines[index]);
}

// A file with draft times: a list of lines, or {lines}. The draft's own
// names are `from` and `sure`.
export function readTimesFile(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error("Filen går inte att läsa som texttider."); }
  const raw = Array.isArray(data) ? data : data?.lines;
  if (!Array.isArray(raw) || !raw.length) throw new Error("Filen innehåller inga texttider.");
  return validateLyricTimes({
    lines: raw.map((line) => ({
      text: line?.text, at: line?.at ?? line?.from ?? null, unsure: line?.unsure === true || line?.sure === false
    }))
  }).lines;
}

// The lines as a subtitle file, "srt" or "vtt", for a video where the song
// begins `offset` seconds in (negative: the video starts inside the song).
// Only the start of a line is known, so it stays until the next one.
export function subtitles(lines, format, offset = 0) {
  const milliseconds = (seconds) => Math.max(0, Math.round((seconds + offset) * 1000));
  const stamp = (ms) => {
    const part = (value, size = 2) => String(Math.floor(value)).padStart(size, "0");
    return `${part(ms / 3600000)}:${part(ms / 60000 % 60)}:${part(ms / 1000 % 60)}${format === "vtt" ? "." : ","}${part(ms % 1000, 3)}`;
  };
  // VTT reads & and < as markup.
  const escape = (text) => (format === "vtt" ? text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") : text);
  const cues = lines.flatMap(({ text, at }, index) => {
    const start = milliseconds(at);
    const end = milliseconds(Math.min(lines[index + 1]?.at ?? Infinity, at + SUBTITLE_SECONDS));
    return end > start ? [`${stamp(start)} --> ${stamp(end)}\n${escape(text)}\n`] : [];
  });
  return format === "vtt" ? `WEBVTT\n\n${cues.join("\n")}` : cues.map((cue, index) => `${index + 1}\n${cue}`).join("\n");
}

export function clock(seconds) {
  const tenths = Math.round(seconds * 10);
  return `${Math.floor(tenths / 600)}:${String(Math.floor((tenths % 600) / 10)).padStart(2, "0")},${tenths % 10}`;
}

const icon = (path) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
const PLAY_ICON = icon("M7 4.8v14.4a1 1 0 0 0 1.5.86l12-7.2a1 1 0 0 0 0-1.72l-12-7.2A1 1 0 0 0 7 4.8z");
const PAUSE_ICON = icon("M7 4h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zm7 0h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z");

// The view. `root` holds the elements, found by data-lt; `save(trackId,
// times)` stores the times and throws when that fails; `onState` shows the
// save state.
export function createLyricTimesEditor({ root, save, onState, mediaUrl, confirm = window.confirm }) {
  const $ = (name) => root.querySelector(`[data-lt="${name}"]`);
  const audio = $("audio");
  const list = $("lines");
  const seek = $("seek");
  let track = null;
  let times = null;
  let selected = 0;
  let playing = -1;
  let history = [];
  let problem = false; // whether the state says why approval failed
  let frame = 0;
  let unsaved = null;
  let running = null;

  const line = () => times.lines[selected];

  // Saves right away, one request at a time; what changes meanwhile goes
  // in the next. Resolves to whether everything is saved. What failed is
  // kept, and sent with the next change or call.
  function flush() {
    if (!unsaved && !running) return Promise.resolve(true);
    running ??= (async () => {
      onState("Sparar…");
      while (unsaved) {
        const next = unsaved;
        unsaved = null;
        try {
          await save(next.id, next.times);
        } catch (error) {
          unsaved ??= next;
          onState(error.message, "error");
          return false;
        }
      }
      onState("Sparat", "is-saved");
      return true;
    })().finally(() => { running = null; });
    return running;
  }

  function changed({ approved = false } = {}) {
    times.approved = approved;
    unsaved = { id: track.id, times: structuredClone(times) };
    flush();
    render();
  }

  function remember() {
    history.push({ lines: structuredClone(times.lines), selected });
    if (history.length > 100) history.shift();
  }

  function play(from) {
    if (from !== undefined) audio.currentTime = Math.max(0, from);
    audio.play().catch((error) => {
      // A pause or a new line right after is no failure.
      if (error.name !== "AbortError") onState("Ljudet kunde inte spelas", "error");
    });
  }

  // Chooses a line and plays it from its time. The list stands still under
  // a click, so the next line is easy to hit.
  function select(index, { clicked = false } = {}) {
    const focus = clicked || list.contains(document.activeElement);
    if (problem) onState("");
    problem = false;
    selected = Math.max(0, Math.min(times.lines.length - 1, index));
    render();
    const row = list.children[selected];
    row?.scrollIntoView({ block: clicked ? "nearest" : "center", behavior: "auto" });
    if (focus) row?.querySelector("button").focus({ preventScroll: true });
    // A line without a time is listened for from the last known one.
    play(line().at ?? times.lines.slice(0, selected).findLast(({ at }) => at !== null)?.at ?? 0);
  }

  function setTime(at, { next = false } = {}) {
    remember();
    const before = line().at;
    Object.assign(line(), { at: round(Math.max(0, at)), unsure: false });
    if (line().at !== before) line().adjusted = true;
    if (next && selected < times.lines.length - 1) selected += 1;
    changed();
    list.children[selected]?.scrollIntoView({ block: "nearest" });
  }

  function skip(seconds) {
    audio.currentTime = Math.max(0, Math.min(audio.duration || Infinity, audio.currentTime + seconds));
    tick();
  }

  function rowFor({ text, at, unsure, adjusted }, index, wrong) {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    const time = document.createElement("span");
    time.className = `lt-time${adjusted ? " is-adjusted" : ""}`;
    if (adjusted) time.title = "Justerad";
    time.textContent = at === null ? "–" : clock(at);
    const words = document.createElement("span");
    words.className = "lt-text";
    words.textContent = text;
    button.append(time, words);
    const note = at === null ? "saknar tid" : wrong ? "fel ordning" : unsure ? "osäker" : "";
    if (note) {
      const mark = document.createElement("span");
      mark.className = `lt-note${wrong ? " is-wrong" : ""}`;
      mark.textContent = note;
      button.append(mark);
    }
    button.setAttribute("aria-current", String(index === selected));
    button.addEventListener("click", () => select(index, { clicked: true }));
    li.append(button);
    li.classList.toggle("is-playing", index === playing);
    return li;
  }

  function render() {
    const focused = [...list.children].findIndex((row) => row.contains(document.activeElement));
    const wrong = new Set(outOfOrder(times.lines));
    list.replaceChildren(...times.lines.map((entry, index) => rowFor(entry, index, wrong.has(index))));
    if (focused >= 0) list.children[focused]?.querySelector("button").focus({ preventScroll: true });
    const stale = Boolean(times.audio && times.audio !== track.audio_object_key);
    $("stale").hidden = !stale;
    $("undo").disabled = !history.length;
    $("approve").disabled = times.approved;
    $("approve").textContent = times.approved ? "✓ Godkända" : "Godkänn tiderna";
    const current = line();
    $("current").textContent = current.text;
    $("earlier").disabled = $("later").disabled = current.at === null;
  }

  function tick() {
    cancelAnimationFrame(frame);
    if (!times) return;
    const now = audio.currentTime;
    const length = audio.duration || Number(track.duration_seconds) || 0;
    seek.max = length;
    seek.value = now;
    seek.setAttribute("aria-valuetext", `${clock(now)} av ${clock(length)}`);
    $("now").textContent = `${clock(now)} / ${clock(length)}`;
    const index = lineAt(times.lines, now);
    if (index !== playing) {
      list.children[playing]?.classList.remove("is-playing");
      playing = index;
      list.children[playing]?.classList.add("is-playing");
    }
    if (!audio.paused) frame = requestAnimationFrame(tick);
  }

  function showPlaying() {
    if (!times) return;
    $("play").innerHTML = audio.paused ? PLAY_ICON : PAUSE_ICON;
    $("play").setAttribute("aria-label", audio.paused ? "Spela" : "Pausa");
    tick();
  }

  for (const event of ["play", "pause", "ended"]) audio.addEventListener(event, showPlaying);
  for (const event of ["loadedmetadata", "seeked"]) audio.addEventListener(event, tick);
  audio.addEventListener("error", () => { if (times) onState("Ljudet kunde inte laddas", "error"); });
  seek.addEventListener("input", () => { audio.currentTime = Number(seek.value); tick(); });
  $("play").addEventListener("click", () => (audio.paused ? play() : audio.pause()));
  $("back").addEventListener("click", () => skip(-STEP_SECONDS));
  $("forward").addEventListener("click", () => skip(STEP_SECONDS));
  $("set").addEventListener("click", () => setTime(audio.currentTime, { next: true }));
  // A nudged line is played again, to hear whether it fits now.
  const nudge = (by) => {
    setTime(line().at + by);
    play(line().at);
  };
  $("earlier").addEventListener("click", () => nudge(-NUDGE_SECONDS));
  $("later").addEventListener("click", () => nudge(NUDGE_SECONDS));
  $("previous").addEventListener("click", () => select(selected - 1));
  $("next").addEventListener("click", () => select(selected + 1));
  $("undo").addEventListener("click", () => {
    const last = history.pop();
    if (!last) return;
    times.lines = last.lines;
    selected = last.selected;
    changed();
  });
  $("approve").addEventListener("click", () => {
    if (!canApprove(times.lines)) {
      const missing = times.lines.findIndex(({ at }) => at === null);
      select(missing >= 0 ? missing : outOfOrder(times.lines)[0]);
      onState(missing >= 0 ? "Saknar tid" : "Fel ordning", "error");
      problem = true;
      return;
    }
    // To approve is to have listened through the song.
    for (const entry of times.lines) entry.unsure = false;
    times.audio = track.audio_object_key;
    changed({ approved: true });
  });
  // The arrows step through the song and its lines while the view is open:
  // on the whole page, as Safari does not focus a button that is clicked.
  // The seek bar and the tabs have their own.
  document.addEventListener("keydown", (event) => {
    if (!times || event.target.closest?.("input, textarea, select, dialog, [role=tablist], [role=menu]") || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "ArrowLeft") skip(-STEP_SECONDS);
    else if (event.key === "ArrowRight") skip(STEP_SECONDS);
    else if (event.key === "ArrowUp") select(selected - 1);
    else if (event.key === "ArrowDown") select(selected + 1);
    else return;
    event.preventDefault();
  });

  return {
    open(nextTrack, lyrics) {
      track = nextTrack;
      const earlier = track.lyric_times;
      times = { audio: earlier?.audio ?? track.audio_object_key, approved: false, lines: mergeTimes(lyrics, earlier?.lines) };
      if (earlier?.videoOffset) times.videoOffset = earlier.videoOffset;
      times.approved = earlier?.approved === true && timesMatchLyrics(earlier, lyrics);
      history = [];
      playing = -1;
      selected = 0;
      audio.src = mediaUrl(track.audio_object_key);
      render();
      showPlaying();
    },
    // Draft times from a file replace the ones there are; returns how many
    // lines got one.
    importDraft(text) {
      const draft = readTimesFile(text);
      const merged = mergeTimes(times.lines.map((entry) => entry.text).join("\n"), draft);
      const count = merged.filter(({ at }) => at !== null).length;
      if (!count) throw new Error("Ingen rad i filen stämmer med låtens sångtext.");
      if (times.lines.some(({ at }) => at !== null) && !confirm("Ersätta tiderna som finns med dem i filen?")) return null;
      remember();
      times.lines = merged;
      times.audio = track.audio_object_key;
      selected = 0;
      changed();
      return { count, total: merged.length };
    },
    save: flush,
    close() {
      if (!times) return;
      audio.pause();
      cancelAnimationFrame(frame);
      times = null;
      audio.removeAttribute("src");
      audio.load();
    }
  };
}
