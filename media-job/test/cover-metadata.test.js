import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { coverXmp, renderImage, renderCoverVariants } from "../src/images.js";

const rights = { title: "Rock & <Roll>\u0007", artist: "The Energy Hour" };
const upload = () => sharp({ create: { width: 1400, height: 1400, channels: 3, background: "#c0392b" } })
  .withExif({ IFD0: { Copyright: "Someone else" }, IFD3: { GPSLatitudeRef: "N" } }).jpeg().toBuffer();

test("a cover and its variants say whose picture they are", async () => {
  const cover = await renderImage(await upload(), "cover", rights);
  const files = [cover.buffer, ...(await renderCoverVariants(cover.buffer, rights)).map(({ buffer }) => buffer)];
  assert.equal(files.length, 4);
  for (const file of files) {
    const { xmp, exif } = await sharp(file).metadata();
    const text = xmp.toString("utf8");
    assert.match(text, /<dc:creator><rdf:Seq><rdf:li>The Energy Hour<\/rdf:li>/);
    assert.match(text, /<dc:rights>.*© The Energy Hour/);
    assert.match(text, /<photoshop:Credit>The Energy Hour</);
    assert.match(text, /Rock &amp; &lt;Roll&gt;</);
    assert.ok(!exif?.toString("latin1").includes("Someone else"), "the upload's own metadata stays behind");
  }
});

test("the same cover and rights give the same file, and no rights give no metadata", async () => {
  const source = await upload();
  const [one, two] = [await renderImage(source, "cover", rights), await renderImage(source, "cover", rights)];
  assert.ok(one.buffer.equals(two.buffer));
  assert.equal((await sharp((await renderImage(source, "thumbnail")).buffer).metadata()).xmp, undefined);
  assert.doesNotMatch(coverXmp(rights), /\u0007/);
});
