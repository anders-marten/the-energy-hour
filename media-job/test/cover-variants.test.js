import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { buildPlaylistEntry, COVER_VARIANT_WIDTHS } from "../src/service.js";
import { renderCoverVariants } from "../src/images.js";
import { validatePlaylistEntry } from "../src/playlist-validation.js";

const square = (side) => sharp({ create: { width: side, height: side, channels: 3, background: "#c0392b" } }).jpeg().toBuffer();

test("cover variants are WebP at the defined widths, never wider than the cover", async () => {
  const big = await renderCoverVariants(await square(1200));
  assert.deepEqual(big.map((variant) => variant.width), COVER_VARIANT_WIDTHS);
  for (const { width, buffer } of big) {
    const meta = await sharp(buffer).metadata();
    assert.equal(meta.format, "webp");
    assert.equal(meta.width, width);
    assert.equal(meta.height, width, "a square cover stays square");
  }
  // The legacy covers are 500 px: 480 and the cover's own width.
  assert.deepEqual((await renderCoverVariants(await square(500))).map((variant) => variant.width), [480, 500]);
  assert.deepEqual((await renderCoverVariants(await square(300))).map((variant) => variant.width), [300]);
});

test("the playlist entry lists the cover variants narrowest first, and passes the schema", () => {
  const row = {
    id: "t1", title: "Test", slug: "test", duration_seconds: "60", featured: false, links: {},
    audio_object_key: "funkma/t1-aaaa1111.m4a", cover_object_key: "funkma/t1-cover-bbbb2222.jpg",
    cover_variants: [{ key: "funkma/t1-cover-800w-cccc3333.webp", width: 800 }, { key: "funkma/t1-cover-400w-dddd4444.webp", width: 400 }]
  };
  const entry = buildPlaylistEntry(row, "https://media.trakks.org");
  assert.deepEqual(entry.coverSet, [
    { url: "https://media.trakks.org/funkma/t1-cover-400w-dddd4444.webp", width: 400 },
    { url: "https://media.trakks.org/funkma/t1-cover-800w-cccc3333.webp", width: 800 }
  ]);
  assert.deepEqual(validatePlaylistEntry(entry, "https://media.trakks.org"), []);
  // Locally, against another media base, the variants are checked against that base.
  assert.deepEqual(validatePlaylistEntry(buildPlaylistEntry(row, "http://localhost:9000/media"), "http://localhost:9000/media"), []);

  assert.equal("coverSet" in buildPlaylistEntry({ ...row, cover_variants: null }, "https://media.trakks.org"), false,
    "no variants yet, no coverSet");
  const elsewhere = { ...entry, coverSet: [{ url: "https://example.com/t1-cover-400w-dddd4444.webp", width: 400 }] };
  assert.ok(validatePlaylistEntry(elsewhere, "https://media.trakks.org").length, "a variant off the media host is rejected");
});
