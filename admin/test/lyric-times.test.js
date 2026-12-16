import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  lyricLines, mergeTimes, outOfOrder, lineAt, canApprove, validateLyricTimes, timesMatchLyrics, readTimesFile, clock
} from "../public/lyric-times.js";
import { validateTrackUpdate } from "../src/service.js";
import { handle } from "../src/handler.js";

const at = (...times) => times.map((time, index) => ({ text: `Rad ${index + 1}`, at: time, unsure: false }));

test("only sung lines count: no blank lines or headings", () => {
  assert.deepEqual(lyricLines("[Verse 1, male vocals]\nHej\r\n\n  (Tokyo) \n"), ["Hej", "(Tokyo)"]);
  assert.deepEqual(lyricLines(null), []);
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
