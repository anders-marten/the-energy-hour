import test from "node:test";
import assert from "node:assert/strict";
import {
  planAudioAction, sha256Hex, buildMediaObjectKey, durationsMatch, isMoovFirst, buildPlaylistEntry, ProcessingError
} from "../src/service.js";

test("plans encode for lossless sources and remux for compressed sources", () => {
  assert.deepEqual(planAudioAction("audio/wav"), { mode: "encode", format: "m4a", contentType: "audio/mp4" });
  assert.deepEqual(planAudioAction("audio/aiff"), { mode: "encode", format: "m4a", contentType: "audio/mp4" });
  assert.deepEqual(planAudioAction("audio/mp4"), { mode: "remux", format: "m4a", contentType: "audio/mp4" });
  assert.deepEqual(planAudioAction("audio/x-m4a"), { mode: "remux", format: "m4a", contentType: "audio/mp4" });
  assert.deepEqual(planAudioAction("audio/mpeg"), { mode: "remux", format: "mp3", contentType: "audio/mpeg" });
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
