import test from "node:test";
import assert from "node:assert/strict";
import { lyricsLocation } from "../../scripts/artist-media.mjs";

const track = { id: "t1", slug: "song", artist_slug: "funkma" };

test("lyricsLocation keeps a lyrics URL on the current media host", () => {
  const url = "https://media.trakks.org/funkma/lyrics/t1.txt";
  assert.deepEqual(lyricsLocation(track, url, "https://media.trakks.org"), { key: "funkma/lyrics/t1.txt", url });
});

test("lyricsLocation moves a lyrics URL from the old media host to the current one", () => {
  assert.deepEqual(
    lyricsLocation(track, "https://media.the-energy-hour.com/funkma/lyrics/t1.txt", "https://media.trakks.org"),
    { key: "funkma/lyrics/t1.txt", url: "https://media.trakks.org/funkma/lyrics/t1.txt" }
  );
});

test("lyricsLocation still rejects lyrics on any other host", () => {
  assert.throws(() => lyricsLocation(track, "https://elsewhere.example/funkma/lyrics/t1.txt", "https://media.trakks.org"));
  assert.throws(() => lyricsLocation(track, "https://media.the-energy-hour.com/hjalmar/lyrics/t1.txt", "https://media.trakks.org"));
});
