import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  lyricLines, editLyrics, mergeTimes, outOfOrder, lineAt, canApprove, validateLyricTimes, timesMatchLyrics, readTimesFile, subtitles, clock
} from "../public/lyric-times.js";
import { validateTrackUpdate } from "../src/service.js";
import { handle } from "../src/handler.js";

const at = (...times) => times.map((time, index) => ({ text: `Rad ${index + 1}`, at: time, unsure: false }));

test("only sung lines count: no blank lines or headings", () => {
  assert.deepEqual(lyricLines("[Verse 1, male vocals]\nHej\r\n\n  (Tokyo) \n"), ["Hej", "(Tokyo)"]);
  assert.deepEqual(lyricLines(null), []);
});

test("a sung line is changed, added or taken out, and the rest of the lyrics stays", () => {
  const lyrics = "[Verse 1]\r\nEtt\nTvå\n\n[Verse 2]\nTre\n\nFyra";
  assert.equal(editLyrics(lyrics, 1, " Två! "), "[Verse 1]\nEtt\nTvå!\n\n[Verse 2]\nTre\n\nFyra");
  assert.equal(editLyrics(lyrics, 2, "Ny", "before"), "[Verse 1]\nEtt\nTvå\n\n[Verse 2]\nNy\nTre\n\nFyra");
  assert.equal(editLyrics(lyrics, 1, "Ny", "after"), "[Verse 1]\nEtt\nTvå\nNy\n\n[Verse 2]\nTre\n\nFyra");
  assert.equal(editLyrics(lyrics, 0, "Ett\nett till"), "[Verse 1]\nEtt\nett till\nTvå\n\n[Verse 2]\nTre\n\nFyra", "a line can be split");
  assert.equal(editLyrics(lyrics, 0, null), "[Verse 1]\nTvå\n\n[Verse 2]\nTre\n\nFyra");
  assert.equal(editLyrics("A\n\nB\n\nC", 1, null), "A\n\nC", "one blank line between the verses");
  assert.equal(editLyrics("A\n\nB", 0, null), "B");
  assert.equal(editLyrics("A\n\nB", 1, null), "A");
});

test("edited lyrics keep the times of the lines that are left", () => {
  const before = [
    { text: "Ett", at: 1, unsure: false }, { text: "Tvoo", at: 2, unsure: false },
    { text: "Tre", at: 3, unsure: true }, { text: "Fyra", at: 4, unsure: false }
  ];
  // A reworded line keeps its time, to be checked again.
  assert.deepEqual(mergeTimes("Ett\nTvå nu\n\nTre!\nFyra", before), [
    { text: "Ett", at: 1, unsure: false }, { text: "Två nu", at: 2, unsure: true },
    { text: "Tre!", at: 3, unsure: true }, { text: "Fyra", at: 4, unsure: false }
  ]);
  // A new line gets none, and moves no other.
  assert.deepEqual(mergeTimes("Ett\nNy\nTvoo\nTre\nFyra\nSist", before).map((line) => line.at), [1, null, 2, 3, 4, null]);
  assert.deepEqual(mergeTimes("Ett\nFyra", before).map((line) => line.at), [1, 4]);
  assert.deepEqual(mergeTimes("Ett\nTvå"), [{ text: "Ett", at: null, unsure: false }, { text: "Två", at: null, unsure: false }]);
});

test("a time set by hand stays marked, until the line is gone", () => {
  const before = [{ text: "Ett", at: 1, unsure: false, adjusted: true }, { text: "Två", at: 2, unsure: false }];
  assert.deepEqual(mergeTimes("Ett\nTvå\nTre", before).map((line) => line.adjusted), [true, undefined, undefined]);
  assert.deepEqual(mergeTimes("Ett nu\nTvå", before)[0], { text: "Ett nu", at: 1, unsure: true, adjusted: true });
  assert.deepEqual(validateLyricTimes({ lines: before }).lines, before);
  assert.equal("adjusted" in validateLyricTimes({ lines: [{ text: "Ett", at: 1, adjusted: "ja" }] }).lines[0], false);
  assert.equal("adjusted" in validateLyricTimes({ lines: [{ text: "Ett", at: null, adjusted: true }] }).lines[0], false);
});

test("repeated lines keep their own times", () => {
  const chorus = ["Höj den", "Sänder", "Höj den", "Sänder"].map((text, index) => ({ text, at: index + 1, unsure: false }));
  assert.deepEqual(mergeTimes("Höj den\nSänder\nHöj den\nSänder", chorus).map((line) => line.at), [1, 2, 3, 4]);
});

test("finds the line being sung, also while the times are out of order", () => {
  const lines = at(2, null, 4, 9);
  assert.deepEqual([0, 2, 3.9, 4, 20].map((time) => lineAt(lines, time)), [-1, 0, 0, 2, 3]);
  assert.deepEqual(outOfOrder(at(1, 5, 5, 4, 6)), [2, 3]);
});

test("approval needs a time on every line, in order, for these lyrics", () => {
  assert.equal(canApprove(at(1, 2, 3)), true);
  assert.equal(canApprove(at(1, null, 3)), false);
  assert.equal(canApprove(at(1, 3, 2)), false);
  assert.equal(canApprove([]), false);
  assert.throws(() => validateLyricTimes({ approved: true, lines: at(1, 3, 2) }), /rätt ordning/);
  assert.equal(validateLyricTimes({ approved: false, lines: at(1, 3, 2) }).approved, false);
  assert.equal(timesMatchLyrics({ lines: at(1, 2) }, "Rad 1\n\nRad 2"), true);
  assert.equal(timesMatchLyrics({ lines: at(1, 2) }, "Rad 1\nRad två"), false);
});

test("the server accepts only well-formed times", () => {
  const patch = validateTrackUpdate({ lyricTimes: { audio: "a/b.m4a", lines: [{ text: "Hej", at: 1.23456, unsure: true, extra: 1 }], junk: 1 } });
  assert.deepEqual(patch, { lyricTimes: { audio: "a/b.m4a", approved: false, lines: [{ text: "Hej", at: 1.23, unsure: true }] } });
  assert.deepEqual(validateTrackUpdate({ lyricTimes: null }), { lyricTimes: null });
  assert.equal("lyricTimes" in validateTrackUpdate({ lyrics: "Hej" }), false);
  for (const bad of ["x", {}, { lines: [{ text: "", at: 1 }] }, { lines: [{ text: "a", at: -1 }] }, { lines: [{ text: "a", at: "1" }] },
    { lines: [{ text: "a", at: NaN }] }, { lines: [null] }, { lines: [], audio: 5 }, { lines: Array(501).fill({ text: "a", at: 1 }) }]) {
    assert.throws(() => validateTrackUpdate({ lyricTimes: bad }), /texttider/);
  }
});

test("reads a draft from the computer", () => {
  assert.deepEqual(readTimesFile('[{"text":"Hej","from":1.5,"sure":false,"words":[]},{"text":"Då","from":3,"sure":true}]'),
    [{ text: "Hej", at: 1.5, unsure: true }, { text: "Då", at: 3, unsure: false }]);
  assert.throws(() => readTimesFile("nej"), /går inte att läsa/);
  assert.throws(() => readTimesFile("[]"), /inga texttider/);
});

test("the video offset is kept only when there is one", () => {
  const lines = at(1);
  assert.equal(validateLyricTimes({ lines, videoOffset: -2.504 }).videoOffset, -2.5);
  assert.equal("videoOffset" in validateLyricTimes({ lines, videoOffset: 0 }), false);
  for (const videoOffset of ["3", NaN, 3601]) assert.throws(() => validateLyricTimes({ lines, videoOffset }), /förskjutning/);
});

test("subtitles show a line until the next, but not through a long break", () => {
  const lines = [{ text: "Här & nu", at: 1.5 }, { text: "<Hej>", at: 4 }, { text: "Sist", at: 3661.25 }];
  assert.equal(subtitles(lines, "srt", 3.5),
    "1\n00:00:05,000 --> 00:00:07,500\nHär & nu\n\n2\n00:00:07,500 --> 00:00:14,500\n<Hej>\n\n3\n01:01:04,750 --> 01:01:11,750\nSist\n");
  assert.equal(subtitles(lines.slice(0, 2), "vtt"),
    "WEBVTT\n\n00:00:01.500 --> 00:00:04.000\nHär &amp; nu\n\n00:00:04.000 --> 00:00:11.000\n&lt;Hej&gt;\n");
});

test("a video that starts inside the song leaves out what is sung before", () => {
  assert.equal(subtitles(at(1, 3, 6), "srt", -4),
    "1\n00:00:00,000 --> 00:00:02,000\nRad 2\n\n2\n00:00:02,000 --> 00:00:09,000\nRad 3\n");
});

test("clock shows tenths and rounds over the minute", () => {
  assert.equal(clock(83.44), "1:23,4");
  assert.equal(clock(59.97), "1:00,0");
});

test("the admin serves the module fresh, and the page has every part it uses", async () => {
  const response = await handle({ httpMethod: "GET", path: "/lyric-times.js", headers: {} });
  assert.equal(response.statusCode, 200);
  assert.match(response.headers["Content-Type"], /^text\/javascript/);
  assert.equal(response.headers["Cache-Control"], "no-cache");
  const source = Buffer.from(response.body, "base64").toString();
  const html = await readFile(new URL("../public/admin.html", import.meta.url), "utf8");
  for (const [, name] of source.matchAll(/\$\("([a-z]+)"\)/g)) assert.match(html, new RegExp(`data-lt="${name}"`), name);
});
