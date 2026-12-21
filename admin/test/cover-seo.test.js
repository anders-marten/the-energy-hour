import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import coverSizesModule from "../../scripts/cover-sizes.js";
import { trackPage } from "../src/track-page.js";
import { missingTrackResponse } from "../../deploy/trakks-pilot/bunny-routing.mjs";

const { imageSize, coverSizes } = coverSizesModule;
const schemaOf = (html) => JSON.parse(html.match(/<script id="music-schema" type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
const cover = "https://media.trakks.org/a/1-cover-aaaa1111.jpg";

test("imageSize reads a JPEG past its metadata, and a PNG", async () => {
  const jpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x06, 1, 2, 3, 4, 0xff, 0xc4, 0x00, 0x03, 9]),
    Buffer.from([0xff, 0xc2, 0x00, 0x11, 8, 0x04, 0xb0, 0x03, 0x20, 3, 0, 0])
  ]);
  assert.deepEqual(imageSize(jpeg), { width: 800, height: 1200 });
  const png = await readFile(new URL("../public/icons/trakks-shards-192.png", import.meta.url));
  assert.deepEqual(imageSize(png), { width: 192, height: 192 });
  for (const broken of [Buffer.alloc(0), Buffer.from("<html>not an image</html>"), jpeg.subarray(0, 16)]) assert.equal(imageSize(broken), null);
});

test("a cover that cannot be read is left out, and each is read once", async () => {
  const calls = [];
  const sizes = await coverSizes([cover, cover, "", undefined, "https://media.trakks.org/gone.jpg"], async (url) => {
    calls.push(url);
    if (url.includes("gone")) throw new Error("HTTP 404");
    return { width: 1200, height: 1200 };
  });
  assert.deepEqual([...sizes], [[cover, { width: 1200, height: 1200 }]]);
  assert.equal(calls.length, 2);
});

test("a track page describes its cover for image search", () => {
  const track = { id: "1", title: 'Love & "Rain"', cover, audio: "", links: {} };
  const html = trackPage(track, {
    slug: "love", coverSize: { width: 1086, height: 1080 },
    next: { title: "All In", slug: "all-in", image: "https://media.trakks.org/a/2-thumbnail.jpg" }
  });
  assert.match(html, /<img class="cover" [^>]*alt="Love &amp; &quot;Rain&quot; – The Energy Hour, cover art"/);
  assert.match(html, /alt="All In – The Energy Hour, cover art" width="56"/);
  assert.match(html, /<meta property="og:image:width" content="1086">\s*<meta property="og:image:height" content="1080">\s*<meta property="og:image:alt" content="Love &amp; /);
  const { image } = schemaOf(html)["@graph"].find((node) => node["@type"] === "MusicRecording");
  assert.equal(image["@type"], "ImageObject");
  assert.equal(image.contentUrl, cover);
  assert.deepEqual([image.width, image.height], [1086, 1080]);
  assert.equal(image.creator["@type"], "Organization", "Google takes only a Person or an Organization");
  assert.equal(image.creator.name, "The Energy Hour");
  assert.equal(image.creditText, "The Energy Hour");
  assert.equal(image.copyrightNotice, "© The Energy Hour");
});

test("no size is claimed when it is unknown, and no cover is described without one", () => {
  const unknown = trackPage({ title: "A", cover, audio: "", links: {} }, { slug: "a" });
  assert.doesNotMatch(unknown, /og:image:width/);
  assert.equal("width" in schemaOf(unknown)["@graph"][1].image, false);
  const none = trackPage({ title: "A", cover: "", audio: "", links: {} }, { slug: "a" });
  assert.equal(schemaOf(none)["@graph"][1].image, undefined);
  assert.match(none, /og:image:alt" content="The Energy Hour"/);
});

test("the cover entries do not disturb the sitemap's other readers", async () => {
  const home = "https://trakks.org/funkma/";
  const xml = `<?xml version="1.0"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
  <url><loc>${home}</loc></url>
  <url><loc>${home}tracks/a/</loc><image:image><image:loc>${cover}</image:loc></image:image></url>
</urlset>\n`;
  // As stats/src/service.js reads it.
  assert.deepEqual([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]), [home, `${home}tracks/a/`]);
  const answer = (slug) => missingTrackResponse(new Request(`${home}tracks/${slug}/`), new Response("", { status: 403 }), async () => new Response(xml));
  assert.equal(await answer("a"), undefined);
  assert.equal((await answer("b")).status, 404);
});
