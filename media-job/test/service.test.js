import test from "node:test";
import assert from "node:assert/strict";
import {
  planAudioAction, sha256Hex, buildMediaObjectKey, durationsMatch, isMoovFirst, buildPlaylistEntry, ProcessingError,
  parseLoudnormJson, planLoudnessGain, gainAfterOvershoot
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
  assert.deepEqual(entry.links, { spotify: "https://open.spotify.com/x" });
});

test("omits the lyrics URL when the track has no lyrics", () => {
  const entry = buildPlaylistEntry({
    id: "t1", title: "Test", slug: "test", lyrics: "", duration_seconds: "1", featured: false, links: {}
  }, "https://media.the-energy-hour.com");
  assert.equal(entry.lyrics, "");
});

// --- Loudness normalisation -------------------------------------------------

const LOUDNORM_LOG = `[Parsed_loudnorm_0 @ 0x1] 
{
	"input_i" : "-10.41",
	"input_tp" : "-0.08",
	"input_lra" : "3.00",
	"input_thresh" : "-20.53",
	"output_i" : "-14.02",
	"output_tp" : "-1.00",
	"output_lra" : "2.90",
	"output_thresh" : "-24.10",
	"normalization_type" : "dynamic",
	"target_offset" : "0.02"
}
[out#0/null @ 0x2] video:0KiB audio:47597KiB
size=N/A time=00:04:13.85 bitrate=N/A speed=45x`;

test("parses loudnorm's JSON block even with log lines after it", () => {
  assert.deepEqual(parseLoudnormJson(LOUDNORM_LOG), { integratedLufs: -10.41, truePeakDbtp: -0.08, loudnessRangeLu: 3 });
});

test("reads silence as -Infinity and a log without measurement as a clear error", () => {
  const silent = parseLoudnormJson('{ "input_i" : "-inf", "input_tp" : "-inf", "input_lra" : "0.00" }');
  assert.equal(silent.integratedLufs, -Infinity);
  assert.equal(silent.truePeakDbtp, -Infinity);
  assert.throws(() => parseLoudnormJson("Output file is empty"), ProcessingError);
});

test("raises a quiet track with headroom all the way to the target", () => {
  assert.deepEqual(planLoudnessGain({ integratedLufs: -20, truePeakDbtp: -9 }), { gainDb: 6, limitedBy: "loudness" });
});

test("stops a dynamic track's gain at the true-peak ceiling, below the target", () => {
  // -18.6 LUFS with a -0.2 dBTP peak: reaching -14 would need +4.6 dB.
  assert.deepEqual(planLoudnessGain({ integratedLufs: -18.6, truePeakDbtp: -0.2 }), { gainDb: -0.8, limitedBy: "true-peak" });
});

test("turns a loud track down to the target", () => {
  assert.deepEqual(planLoudnessGain({ integratedLufs: -7.6, truePeakDbtp: 0.8 }), { gainDb: -6.4, limitedBy: "loudness" });
});

test("honours another target and ceiling", () => {
  assert.equal(planLoudnessGain({ integratedLufs: -20, truePeakDbtp: -10 }, { targetLufs: -16, ceilingDbtp: -2 }).gainDb, 4);
});

test("refuses a silent track instead of applying an absurd gain", () => {
  assert.throws(() => planLoudnessGain({ integratedLufs: -Infinity, truePeakDbtp: -Infinity }), ProcessingError);
  assert.throws(() => planLoudnessGain({ integratedLufs: -75, truePeakDbtp: -60 }), ProcessingError);
});

test("keeps an encode within the ceiling and lowers the gain after an overshoot", () => {
  assert.equal(gainAfterOvershoot(-3, -1.2), null);
  assert.equal(gainAfterOvershoot(-3, -0.97), null); // within the tolerance
  assert.equal(gainAfterOvershoot(-3, -0.7), -3.4); // 0.3 dB over + 0.1 dB margin
});
