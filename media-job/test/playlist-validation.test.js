import test from "node:test";
import assert from "node:assert/strict";
import { validatePlaylistEntry } from "../src/playlist-validation.js";

const validEntry = {
  title: "Test Track",
  id: "test-track",
  cover: "https://media.the-energy-hour.com/test-track-cover-aaaaaaaa.jpg",
  thumbnail: "https://media.the-energy-hour.com/test-track-thumbnail-bbbbbbbb.jpg",
  teaser: "A teaser",
  story: "",
  lyrics: "",
  credits: "",
  audio: "https://media.the-energy-hour.com/test-track-cccccccc.m4a",
  duration: 123.4,
  featured: false,
  links: { spotify: "" }
};

test("accepts a well-formed playlist entry", () => {
  assert.deepEqual(validatePlaylistEntry(validEntry), []);
});

test("accepts a remix or version as release type, and no unknown one", () => {
  assert.deepEqual(validatePlaylistEntry({ ...validEntry, release: { type: "Remix" } }), []);
  assert.deepEqual(validatePlaylistEntry({ ...validEntry, release: { type: "Version" }, remixOf: "t-1" }), []);
  assert.ok(validatePlaylistEntry({ ...validEntry, release: { type: "Mixtape" } }).length > 0);
});

test("rejects an entry missing the required title", () => {
  const { title, ...withoutTitle } = validEntry;
  const errors = validatePlaylistEntry(withoutTitle);
  assert.ok(errors.length > 0);
});

test("rejects an audio URL that is not on the media bucket", () => {
  const errors = validatePlaylistEntry({ ...validEntry, audio: "https://evil.example.com/track.m4a" });
  assert.ok(errors.some((e) => e.includes("audio")));
});

test("accepts empty-string links (no placeholder has been filled in yet)", () => {
  const errors = validatePlaylistEntry({ ...validEntry, links: { spotify: "", appleMusic: "", tidal: "" } });
  assert.deepEqual(errors, []);
});

test("validates against a different mediaBase for local testing, without weakening the real domain check", () => {
  const localBase = "http://127.0.0.1:8791/the-energy-hour-media-local";
  const localEntry = {
    ...validEntry,
    cover: `${localBase}/test-track-cover-aaaaaaaa.jpg`,
    thumbnail: `${localBase}/test-track-thumbnail-bbbbbbbb.jpg`,
    audio: `${localBase}/test-track-cccccccc.m4a`
  };
  // Valid against the matching base...
  assert.deepEqual(validatePlaylistEntry(localEntry, localBase), []);
  // ...but still rejected against the real production base, since the
  // URLs don't actually point there.
  assert.ok(validatePlaylistEntry(localEntry).length > 0);
  // The real production base's own validation must stay unaffected.
  assert.deepEqual(validatePlaylistEntry(validEntry), []);
});

test("accepts media on media.trakks.org and on the old media.the-energy-hour.com", () => {
  const onTrakks = Object.fromEntries(Object.entries(validEntry).map(([key, value]) => [
    key, typeof value === "string" ? value.replace("https://media.the-energy-hour.com/", "https://media.trakks.org/") : value
  ]));
  assert.equal(onTrakks.audio, "https://media.trakks.org/test-track-cccccccc.m4a");
  assert.deepEqual(validatePlaylistEntry(onTrakks), []);
  assert.deepEqual(validatePlaylistEntry(onTrakks, "https://media.trakks.org"), []);
  assert.deepEqual(validatePlaylistEntry(validEntry, "https://media.trakks.org"), []);
  assert.ok(validatePlaylistEntry({ ...validEntry, audio: "https://media.trakks.org.evil.example/t-cccccccc.m4a" }).length > 0);
});
