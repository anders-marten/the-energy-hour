import test from "node:test";
import assert from "node:assert/strict";
import {
  planAudioAction, sha256Hex, buildMediaObjectKey, durationsMatch, isMoovFirst, ProcessingError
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
