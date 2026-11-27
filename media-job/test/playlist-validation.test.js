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
