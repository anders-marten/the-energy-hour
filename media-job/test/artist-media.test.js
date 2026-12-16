import test from "node:test";
import assert from "node:assert/strict";
import { buildPlaylistEntry } from "../src/service.js";
import { validatePlaylistEntry } from "../src/playlist-validation.js";
import { lyricsLocation, publishedLyricTimes } from "../../scripts/artist-media.mjs";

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

test("only approved lyric times, made for the track's audio, are published", () => {
  const times = { audio: "funkma/t1-aaaa1111.m4a", approved: true, lines: [{ text: "Ett", at: 1 }, { text: "Två", at: 2.5 }] };
  const row = { ...track, title: "Song", duration_seconds: "60", audio_object_key: "funkma/t1-aaaa1111.m4a", lyrics: "Ett\nTvå", lyric_times: times };
  assert.deepEqual(publishedLyricTimes(row), [1, 2.5]);
  assert.deepEqual(publishedLyricTimes({ ...row, lyric_times: { ...times, audio: null } }), [1, 2.5]);
  assert.equal(publishedLyricTimes({ ...row, lyric_times: { ...times, approved: false } }), undefined);
  assert.equal(publishedLyricTimes({ ...row, audio_object_key: "funkma/t1-bbbb2222.m4a" }), undefined, "another audio file");
  assert.equal(publishedLyricTimes({ ...row, lyrics: "" }), undefined);
  assert.equal(publishedLyricTimes({ ...row, lyric_times: null }), undefined);

  const base = "https://media.trakks.org";
  const entry = buildPlaylistEntry(row, base, `${base}/funkma/lyrics/t1.txt`, publishedLyricTimes(row));
  assert.deepEqual(entry.lyricTimes, [1, 2.5]);
  assert.deepEqual(validatePlaylistEntry(entry, base), []);
  assert.equal("lyricTimes" in JSON.parse(JSON.stringify(buildPlaylistEntry(row, base))), false);
});
