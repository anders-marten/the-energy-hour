import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { renderImage, renderSceneImage } from "../src/images.js";
import { buildPlaylistEntry } from "../src/service.js";
import { validatePlaylistEntry } from "../src/playlist-validation.js";
import { publishedImages } from "../../scripts/artist-media.mjs";

const MEDIA = "https://media.trakks.org";
// A photo as a phone saves it: lying down, with a note that it was held
// upright and where it was taken.
const photo = (width, height) => sharp({ create: { width, height, channels: 3, background: "#c96a00" } })
  .withExif({ IFD0: { Make: "Phone" }, IFD3: { GPSLatitude: "59/1 20/1 0/1" } })
  .withMetadata({ orientation: 6 }).jpeg().toBuffer();

test("a scene picture is upright in two sizes, without the phone's notes", async () => {
  const variants = await renderSceneImage(await photo(3000, 2000));
  assert.deepEqual(variants.map(({ width, height }) => [width, height]), [[853, 1280], [1365, 2048]]);
  for (const { buffer } of variants) {
    const metadata = await sharp(buffer).metadata();
    assert.equal(metadata.format, "webp");
    assert.equal(metadata.exif, undefined);
    assert.equal(metadata.orientation, undefined);
  }
});

test("a small scene picture is not made larger", async () => {
  assert.deepEqual((await renderSceneImage(await photo(900, 600))).map(({ width, height }) => [width, height]), [[600, 900]]);
});

test("a cover from a phone is turned upright too", async () => {
  const { width, height } = await renderImage(await photo(1600, 1200), "cover");
  assert.deepEqual([width, height], [1200, 1600]);
});

test("the playlist entry carries the pictures in order, and nothing without any", async () => {
  const key = (size) => `the-energy-hour/abc-scene-0123abcd-${size}-89abcdef.webp`;
  const rows = [{ focus_x: 20, focus_y: 35, variants: [{ key: key(1280), width: 853, height: 1280 }, { key: key(2048), width: 1365, height: 2048 }] }];
  const images = await publishedImages({ query: async () => ({ rows }) }, "abc", `${MEDIA}/`);
  assert.deepEqual(images, [{ x: 20, y: 35, set: [
    { url: `${MEDIA}/${key(1280)}`, width: 853, height: 1280 }, { url: `${MEDIA}/${key(2048)}`, width: 1365, height: 2048 }
  ] }]);
  const row = { id: "abc", title: "T", slug: "t", cover_object_key: "abc-cover-01234567.jpg", audio_object_key: "abc-01234567.m4a", duration_seconds: "1" };
  assert.deepEqual(validatePlaylistEntry(JSON.parse(JSON.stringify(buildPlaylistEntry(row, MEDIA, "", undefined, images))), MEDIA), []);
  assert.equal(await publishedImages({ query: async () => ({ rows: [] }) }, "abc", MEDIA), undefined);
  assert.equal("images" in JSON.parse(JSON.stringify(buildPlaylistEntry(row, MEDIA))), false);
});

test("a database without the table has no pictures; other errors are not hidden", async () => {
  const failing = (code) => ({ query: async () => { throw Object.assign(new Error("no"), { code }); } });
  assert.equal(await publishedImages(failing("42P01"), "abc", MEDIA), undefined);
  await assert.rejects(publishedImages(failing("57P01"), "abc", MEDIA));
});
