import test from "node:test";
import assert from "node:assert/strict";
import {
  planAudioAction, sha256Hex, buildMediaObjectKey, durationsMatch, isMoovFirst, buildPlaylistEntry, ProcessingError,
  parseEbur128Summary, planLoudnessGain, gainAfterOvershoot, renderAfterOvershoot
} from "../src/service.js";

test("plans an AAC encode for every supported source, since normalisation changes every sample", () => {
  for (const type of ["audio/wav", "audio/aiff", "audio/x-aiff", "audio/mp4", "audio/x-m4a", "audio/mpeg"]) {
    assert.deepEqual(planAudioAction(type), { mode: "encode", format: "m4a", contentType: "audio/mp4" });
  }
  assert.throws(() => planAudioAction("video/mp4"), ProcessingError);
});

test("builds a stable, content-addressed media object key", () => {
  const buffer = Buffer.from("same bytes");
  const keyA = buildMediaObjectKey("my-track", buffer, "m4a");
  const keyB = buildMediaObjectKey("my-track", buffer, "m4a");
  assert.equal(keyA, keyB);
  assert.match(keyA, /^my-track-[0-9a-f]{8}\.m4a$/);
  assert.notEqual(keyA, buildMediaObjectKey("my-track", Buffer.from("different bytes"), "m4a"));
});

test("sha256Hex hashes consistently", () => {
  assert.equal(sha256Hex(Buffer.from("x")), sha256Hex(Buffer.from("x")));
  assert.notEqual(sha256Hex(Buffer.from("x")), sha256Hex(Buffer.from("y")));
});

test("durationsMatch allows the configured tolerance", () => {
  assert.equal(durationsMatch(120, 120.4), true);
  assert.equal(durationsMatch(120, 120.6), false);
  assert.equal(durationsMatch(120, Number.NaN), false);
});

test("durationsMatch coerces numeric strings (as returned by pg for numeric columns)", () => {
  assert.equal(durationsMatch("2", 2.1), true);
  assert.equal(durationsMatch("2", 2.9), false);
});

test("isMoovFirst detects moov/mdat ordering", () => {
  assert.equal(isMoovFirst(Buffer.from("....moov....mdat....")), true);
  assert.equal(isMoovFirst(Buffer.from("....mdat....moov....")), false);
  assert.equal(isMoovFirst(Buffer.from("....mdat....")), false);
});

test("builds an absolute-URL playlist entry from a track row", () => {
  const entry = buildPlaylistEntry({
    id: "t1", title: "Test", slug: "test", teaser: "Teaser", story: "", lyrics: "Lyrics text",
    credits: "", release_type: "Single", release_date: "2026-01-01", label: null, isrc: null, barcode: null,
    audio_object_key: "t1-aaaa1111.m4a", cover_object_key: "t1-cover-bbbb2222.jpg", thumbnail_object_key: null,
    duration_seconds: "123.4", featured: true, links: { spotify: "https://open.spotify.com/x" }
  }, "https://media.the-energy-hour.com", "https://media.the-energy-hour.com/lyrics/test.txt");

  assert.equal(entry.audio, "https://media.the-energy-hour.com/t1-aaaa1111.m4a");
  assert.equal(entry.cover, "https://media.the-energy-hour.com/t1-cover-bbbb2222.jpg");
  assert.equal(entry.thumbnail, "");
  assert.equal(entry.slug, "test");
  assert.equal(entry.lyrics, "https://media.the-energy-hour.com/lyrics/test.txt");
  assert.equal(entry.duration, 123.4);
  assert.equal(entry.release.type, "Single");
  assert.equal(entry.release.label, undefined);
  assert.equal(entry.remixOf, undefined);
  assert.equal(buildPlaylistEntry({ id: "t2", remix_of_id: "t1" }, "https://media.trakks.org").remixOf, "t1");
  assert.deepEqual(entry.links, { spotify: "https://open.spotify.com/x" });
});

test("omits the lyrics URL when the track has no lyrics", () => {
  const entry = buildPlaylistEntry({
    id: "t1", title: "Test", slug: "test", lyrics: "", duration_seconds: "1", featured: false, links: {}
  }, "https://media.the-energy-hour.com");
  assert.equal(entry.lyrics, "");
});

// --- Loudness normalisation -------------------------------------------------

const EBUR128_LOG = `[Parsed_ebur128_0 @ 0x1] Summary:

  Integrated loudness:
    I:         -10.4 LUFS
    Threshold: -20.5 LUFS

  Loudness range:
    LRA:         3.0 LU
    Threshold: -30.4 LUFS
    LRA low:   -12.3 LUFS
    LRA high:   -9.4 LUFS

  True peak:
    Peak:       -0.1 dBFS
[out#0/null @ 0x2] video:0KiB audio:47597KiB
size=N/A time=00:04:13.85 bitrate=N/A speed=348x`;

test("parses ebur128's summary even with log lines after it", () => {
  assert.deepEqual(parseEbur128Summary(EBUR128_LOG), { integratedLufs: -10.4, truePeakDbtp: -0.1, loudnessRangeLu: 3 });
});

test("reads silence and refuses a log without a summary", () => {
  const silent = parseEbur128Summary(EBUR128_LOG.replace("-10.4 LUFS", "-70.0 LUFS").replace("-0.1 dBFS", "-inf dBFS"));
  assert.equal(silent.integratedLufs, -70);
  assert.equal(silent.truePeakDbtp, -Infinity);
  assert.throws(() => parseEbur128Summary("Output file is empty"), ProcessingError);
});

test("raises a quiet track with headroom all the way to the target", () => {
  assert.deepEqual(planLoudnessGain({ integratedLufs: -20, truePeakDbtp: -9 }), { gainDb: 6, limitedBy: "loudness", limiterDbtp: null });
});

test("stops a dynamic track's gain at the true-peak ceiling, below the target", () => {
  // -18.6 LUFS with a -0.2 dBTP peak: reaching -14 would need +4.6 dB.
  assert.deepEqual(planLoudnessGain({ integratedLufs: -18.6, truePeakDbtp: -0.2 }), { gainDb: -0.8, limitedBy: "true-peak", limiterDbtp: null });
});

test("turns a loud track down to the target", () => {
  assert.deepEqual(planLoudnessGain({ integratedLufs: -7.6, truePeakDbtp: 0.8 }), { gainDb: -6.4, limitedBy: "loudness", limiterDbtp: null });
});

test("honours another target and ceiling", () => {
  assert.equal(planLoudnessGain({ integratedLufs: -20, truePeakDbtp: -10 }, { targetLufs: -16, ceilingDbtp: -2 }).gainDb, 4);
});

test("refuses a silent track instead of applying an absurd gain", () => {
  assert.throws(() => planLoudnessGain({ integratedLufs: -Infinity, truePeakDbtp: -Infinity }), ProcessingError);
  assert.throws(() => planLoudnessGain({ integratedLufs: -75, truePeakDbtp: -60 }), ProcessingError);
  // What ebur128 reports for digital silence.
  assert.throws(() => planLoudnessGain({ integratedLufs: -70, truePeakDbtp: -Infinity }), ProcessingError);
});

test("keeps an encode within the ceiling and lowers the gain after an overshoot", () => {
  assert.equal(gainAfterOvershoot(-3, -1.2), null);
  assert.equal(gainAfterOvershoot(-3, -0.97), null); // within the tolerance
  assert.equal(gainAfterOvershoot(-3, -0.7), -3.4); // 0.3 dB over + 0.1 dB margin
});

// --- Limiter (on unless the upload opts out) ---------------------------------

test("with the limiter, lets the gain push the peaks up to 2 dB over the ceiling", () => {
  // -18.6 LUFS, -0.2 dBTP: +1.2 dB puts the peaks at +1.0, which the limiter
  // at -1.2 dBTP pulls back under the -1 dBTP ceiling.
  assert.deepEqual(planLoudnessGain({ integratedLufs: -18.6, truePeakDbtp: -0.2 }, { limiter: true }),
    { gainDb: 1.2, limitedBy: "true-peak", limiterDbtp: -1.2 });
});

test("runs no limiter when the gain alone keeps the peaks under the ceiling", () => {
  assert.deepEqual(planLoudnessGain({ integratedLufs: -7.6, truePeakDbtp: 0.8 }, { limiter: true }),
    { gainDb: -6.4, limitedBy: "loudness", limiterDbtp: null });
  // Reaches the target with less than the full allowance: still limited.
  assert.deepEqual(planLoudnessGain({ integratedLufs: -14.4, truePeakDbtp: 0 }, { limiter: true }),
    { gainDb: 0.4, limitedBy: "loudness", limiterDbtp: -1.2 });
});

test("lowers the limiter threshold, not the gain, after an overshoot with the limiter", () => {
  assert.equal(renderAfterOvershoot({ gainDb: 1.2, limiterDbtp: -1.2 }, -1.0), null);
  assert.deepEqual(renderAfterOvershoot({ gainDb: 1.2, limiterDbtp: -1.2 }, -0.5), { gainDb: 1.2, limiterDbtp: -1.8 });
  assert.deepEqual(renderAfterOvershoot({ gainDb: -3, limiterDbtp: null }, -0.7), { gainDb: -3.4, limiterDbtp: null });
});
