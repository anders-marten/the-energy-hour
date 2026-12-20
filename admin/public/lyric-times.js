// The times of the lyrics' lines (AND-174): the rules, shared with the
// server, and the view in the admin's Lyrics tab where they are corrected
// by ear. The times are kept as {audio, approved, lines: [{text, at,
// unsure}]}: `at` is in seconds, or null for a line without a time;
// `unsure` marks a time nobody has checked; `adjusted`, left out when it is
// not so, one that was set by hand; `audio` is the key of the file the times
// were made for. `videoOffset`, left out when it is 0, is how many
// seconds into the song's video the song begins.

export const MAX_LINES = 500;
const MAX_LINE_LENGTH = 1000;
const MAX_SECONDS = 6 * 3600;
export const STEP_SECONDS = 5;
const NUDGE_SECONDS = 0.1;
const MAX_OFFSET_SECONDS = 3600;
// How long a subtitle stays when the next line is far off.
const SUBTITLE_SECONDS = 7;

// The lines that are sung: no blank lines and no "[Verse 1]" headings.
const isSung = (line) => Boolean(line) && !/^\[.*\]$/.test(line);
export function lyricLines(lyrics) {
  return String(lyrics || "").normalize("NFC").split(/\r?\n/).map((line) => line.trim()).filter(isSung);
}

// The lyrics with the sung line `index` replaced by `text`, taken out when
// that is null, or with `text` put right "before" or "after" it. Everything
// else stays, also the blank lines and headings the times leave out.
export function editLyrics(lyrics, index, text, place = "edit") {
  const rows = String(lyrics || "").split(/\r?\n/);
  const row = rows.flatMap((line, at) => (isSung(line.trim()) ? [at] : []))[index];
  const added = text === null ? [] : text.trim().split(/\r?\n/).map((line) => line.trim());
  rows.splice(place === "after" ? row + 1 : row, place === "edit" ? 1 : 0, ...added);
  // A verse that is gone leaves one blank line behind, not two.
  if (!added.length && !rows[row - 1]?.trim() && !rows[row]?.trim()) rows.splice(row, 1);
  return rows.join("\n").trim();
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
    if (typeof line?.text !== "string" || !line.text.trim() || line.text.length > MAX_LINE_LENGTH) fail();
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
// times, lyrics)` stores the times, and in the same request the lyrics when
// their lines were edited (undefined otherwise), and throws when that fails;
// `onState` shows the save state.
export function createLyricTimesEditor({ root, save, onState, mediaUrl, confirm = window.confirm }) {
  const $ = (name) => root.querySelector(`[data-lt="${name}"]`);
  const audio = $("audio");
  const list = $("lines");
  const seek = $("seek");
  let track = null;
  let times = null;
  let lyrics = ""; // as a whole, with blank lines and headings
  let stored = null; // {lyrics}: what the server has, null when not known
  let editing = null; // the open text field: {place, at, form, field, problem}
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
          await save(next.id, next.times, next.lyrics === next.stored.lyrics ? undefined : next.lyrics);
          next.stored.lyrics = next.lyrics;
        } catch (error) {
          next.stored.lyrics = null;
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
    unsaved = { id: track.id, times: structuredClone(times), lyrics, stored };
    flush();
    render();
  }

  function remember() {
    history.push({ lines: structuredClone(times.lines), lyrics, selected });
    if (history.length > 100) history.shift();
  }

  function play(from) {
    if (from !== undefined) audio.currentTime = Math.max(0, from);
    audio.play().catch((error) => {
      // A pause or a new line right after is no failure.
      if (error.name !== "AbortError") onState("Ljudet kunde inte spelas", "error");
    });
  }

  // Opens a text field for the chosen line ("edit"), or for a new one
  // "before" or "after" it. A new line gets the time of this moment when
  // that is between its neighbours, to be checked, and else none.
  function edit(place) {
    const index = selected + (place === "after" ? 1 : 0);
    const now = round(audio.currentTime);
    const before = times.lines.slice(0, index).findLast(({ at }) => at !== null)?.at ?? 0;
    const after = times.lines.slice(index).find(({ at }) => at !== null)?.at ?? Infinity;
    editing = { place, at: now > before && now < after ? now : null, ...editForm(place) };
    render();
    editing.field.focus({ preventScroll: true });
    fitField();
    // The row, as its scroll margins keep it clear of the bars.
    list.children[selected].scrollIntoView({ block: "nearest" });
  }

  function fitField() {
    const { field } = editing;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight + 2}px`;
  }

  // Closes the text field and goes back to the line.
  function closeEdit() {
    editing = null;
    render();
    list.children[selected]?.querySelector(".lt-line").focus({ preventScroll: true });
  }

  // Takes in what the text field holds; false when it cannot be used. An
  // empty field is an error only when the reader asks to save it.
  function finishEdit({ asked = false } = {}) {
    if (!editing) return true;
    const { place, at, field, problem: note } = editing;
    const text = field.value.trim();
    if (place === "edit" ? text === line().text || (!text && !asked) : !text) {
      closeEdit();
      return true;
    }
    const texts = lyricLines(text);
    const error = !text ? "Skriv en text, eller radera raden."
      : !texts.length ? "Text inom [ ] är en rubrik och får ingen tid."
      : texts.some(({ length }) => length > MAX_LINE_LENGTH) ? "Raden är för lång."
      : times.lines.length + texts.length > MAX_LINES ? "Sångtexten har för många rader." : "";
    if (error) {
      note.textContent = error;
      field.setAttribute("aria-invalid", "true");
      field.focus();
      return false;
    }
    remember();
    lyrics = editLyrics(lyrics, selected, text, place);
    // Several lines in the field become lines of their own, the first with
    // the time.
    const more = texts.slice(1).map((words) => ({ text: words, at: null, unsure: false }));
    if (place === "edit") {
      line().text = texts[0];
      times.lines.splice(selected + 1, 0, ...more);
    } else {
      if (place === "after") selected += 1;
      times.lines.splice(selected, 0, { text: texts[0], at, unsure: at !== null }, ...more);
    }
    editing = null;
    changed();
    closeEdit();
    return true;
  }

  function removeLine() {
    remember();
    lyrics = editLyrics(lyrics, selected, null);
    times.lines.splice(selected, 1);
    selected = Math.min(selected, times.lines.length - 1);
    editing = null;
    changed();
    closeEdit();
  }

  function editForm(place) {
    const form = document.createElement("form");
    form.className = "lt-edit";
    const label = document.createElement("label");
    label.htmlFor = "lt-edit-text";
    label.textContent = place === "edit" ? "Ändra raden" : place === "before" ? "Ny rad före" : "Ny rad efter";
    const field = document.createElement("textarea");
    field.id = "lt-edit-text";
    field.rows = 1;
    field.value = place === "edit" ? line().text : "";
    const problem = document.createElement("p");
    problem.className = "hint field-problem";
    problem.id = "lt-edit-problem";
    problem.setAttribute("role", "alert");
    field.setAttribute("aria-describedby", problem.id);
    const button = (text, kind, action) => {
      const item = document.createElement("button");
      item.type = action ? "button" : "submit";
      item.className = `btn ${kind}`;
      item.textContent = text;
      if (action) item.addEventListener("click", action);
      return item;
    };
    const row = (...buttons) => {
      const group = document.createElement("div");
      group.className = "lt-row";
      group.append(...buttons);
      return group;
    };
    form.append(label, field, problem);
    if (times.approved) {
      const hint = document.createElement("p");
      hint.className = "hint";
      hint.textContent = "Sångtexten försvinner ur låtens scen tills du godkänner tiderna igen.";
      form.append(hint);
    }
    form.append(row(button("Avbryt", "", closeEdit), button("Spara raden", "btn-primary")));
    if (place === "edit") {
      const remove = button("Radera", "btn-danger", removeLine);
      remove.disabled = times.lines.length < 2;
      // What was typed is kept when a new line is asked for.
      const insert = (where) => () => { if (finishEdit()) edit(where); };
      form.append(row(button("+ Rad före", "", insert("before")), button("+ Rad efter", "", insert("after")), remove));
    }
    form.addEventListener("submit", (event) => { event.preventDefault(); finishEdit({ asked: true }); });
    field.addEventListener("input", () => {
      problem.textContent = "";
      field.removeAttribute("aria-invalid");
      fitField();
    });
    form.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Escape") closeEdit();
      else if (event.key === "Enter" && event.target === field && !event.shiftKey) finishEdit({ asked: true });
      else return;
      event.preventDefault();
      event.stopPropagation();
    });
    return { form, field, problem };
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
    if (focus) row?.querySelector(".lt-line").focus({ preventScroll: true });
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

  function rowFor(entry, index, wrong) {
    const { text, at, unsure, adjusted } = entry;
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "lt-line";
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
    button.addEventListener("click", () => {
      // The open text field is taken in first, which can move the lines.
      if (finishEdit()) select(times.lines.indexOf(entry), { clicked: true });
    });
    li.append(button);
    if (editing && index === selected) {
      button.hidden = editing.place === "edit";
      if (editing.place === "after") li.append(editing.form);
      else li.prepend(editing.form);
    }
    li.classList.toggle("is-playing", index === playing);
    return li;
  }

  function render() {
    const focused = [...list.children].findIndex((row) => row.contains(document.activeElement));
    const wrong = new Set(outOfOrder(times.lines));
    list.replaceChildren(...times.lines.map((entry, index) => rowFor(entry, index, wrong.has(index))));
    if (focused >= 0 && !editing) list.children[focused]?.querySelector(".lt-line").focus({ preventScroll: true });
    const stale = Boolean(times.audio && times.audio !== track.audio_object_key);
    $("stale").hidden = !stale;
    // With the text field open only the player's own buttons work.
    const busy = Boolean(editing);
    for (const name of ["edit", "set", "previous", "next"]) $(name).disabled = busy;
    $("undo").disabled = busy || !history.length;
    $("approve").disabled = busy || times.approved;
    $("approve").textContent = times.approved ? "✓ Godkända" : "Godkänn tiderna";
    const current = line();
    $("current").textContent = current.text;
    $("earlier").disabled = $("later").disabled = busy || current.at === null;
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
  $("edit").addEventListener("click", () => edit("edit"));
  $("undo").addEventListener("click", () => {
    const last = history.pop();
    if (!last) return;
    times.lines = last.lines;
    lyrics = last.lyrics;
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
    if (!times || editing || event.target.closest?.("input, textarea, select, dialog, [role=tablist], [role=menu]") || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "ArrowLeft") skip(-STEP_SECONDS);
    else if (event.key === "ArrowRight") skip(STEP_SECONDS);
    else if (event.key === "ArrowUp") select(selected - 1);
    else if (event.key === "ArrowDown") select(selected + 1);
    else return;
    event.preventDefault();
  });

  return {
    // `nextLyrics` are the track's, as they are saved.
    open(nextTrack, nextLyrics) {
      track = nextTrack;
      lyrics = nextLyrics;
      stored = { lyrics };
      editing = null;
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
    // lines got one. `confirm` may answer with a promise.
    async importDraft(text) {
      if (!finishEdit()) return null;
      const draft = readTimesFile(text);
      const merged = mergeTimes(times.lines.map((entry) => entry.text).join("\n"), draft);
      const count = merged.filter(({ at }) => at !== null).length;
      if (!count) throw new Error("Ingen rad i filen stämmer med låtens sångtext.");
      const opened = times;
      if (times.lines.some(({ at }) => at !== null) && !await confirm("Ersätta tiderna som finns med dem i filen?")) return null;
      if (times !== opened) return null;
      remember();
      times.lines = merged;
      times.audio = track.audio_object_key;
      selected = 0;
      changed();
      return { count, total: merged.length };
    },
    // An open text field is taken in first; false when it cannot be.
    save: async () => finishEdit() && flush(),
    // Returns the lyrics as they are now, saved or on their way.
    close() {
      if (!times) return lyrics;
      finishEdit();
      audio.pause();
      cancelAnimationFrame(frame);
      times = null;
      editing = null;
      audio.removeAttribute("src");
      audio.load();
      return lyrics;
    }
  };
}
