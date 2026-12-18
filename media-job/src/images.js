import sharp from "sharp";
import { IMAGE_TARGET_WIDTH, COVER_VARIANT_WIDTHS, SCENE_IMAGE_SIZES, pickCoverColor } from "./service.js";

const xml = (value) => String(value).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch])
  // Control characters are not allowed in XML at all.
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");

/**
 * The IPTC photo metadata of a cover, as XMP: its title, and the artist as
 * creator, credit line and copyright holder. Google reads these from the file
 * and can show them next to the picture in image search.
 */
export function coverXmp({ title, artist }) {
  const alt = (value) => `<rdf:Alt><rdf:li xml:lang="x-default">${xml(value)}</rdf:li></rdf:Alt>`;
  return `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/">
<dc:title>${alt(title)}</dc:title>
<dc:creator><rdf:Seq><rdf:li>${xml(artist)}</rdf:li></rdf:Seq></dc:creator>
<dc:rights>${alt(`© ${artist}`)}</dc:rights>
<photoshop:Credit>${xml(artist)}</photoshop:Credit>
</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;
}

// Only the metadata written here goes into the file, never the upload's own.
const withRights = (image, rights) => (rights ? image.withXmp(coverXmp(rights)) : image);

/**
 * Normalizes an uploaded cover/thumbnail image to its defined target width
 * (never upscaling) and re-encodes it as JPEG for a predictable content type.
 * A photo that says how it was held is turned upright first; that note, and
 * where it was taken, do not follow along. With rights ({ title, artist })
 * the file says whose picture it is (see coverXmp).
 */
export async function renderImage(buffer, kind, rights = null) {
  const resized = await withRights(sharp(buffer), rights)
    .autoOrient()
    .resize({ width: IMAGE_TARGET_WIDTH[kind], withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer({ resolveWithObject: true });
  return {
    width: resized.info.width,
    height: resized.info.height,
    contentType: "image/jpeg",
    buffer: resized.data
  };
}

/**
 * The player panel colour for a cover image (see pickCoverColor in
 * service.js). A 48x48 copy keeps the pixel scan cheap.
 */
export async function coverColor(buffer) {
  const { data, info } = await sharp(buffer)
    .resize(48, 48, { fit: "cover" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return pickCoverColor(data, info.channels);
}

/**
 * The cover's WebP renderings for responsive images, one per
 * COVER_VARIANT_WIDTHS entry, never upscaled: a narrower cover gets fewer,
 * the widest at its own width. Returns [{ width, buffer }], narrowest first.
 * rights as for renderImage.
 */
export async function renderCoverVariants(buffer, rights = null) {
  const { width: sourceWidth } = await sharp(buffer).metadata();
  const widths = [...new Set(COVER_VARIANT_WIDTHS.map((width) => Math.min(width, sourceWidth)))];
  return Promise.all(widths.map(async (width) => {
    const { data, info } = await withRights(sharp(buffer), rights)
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: 78 })
      .toBuffer({ resolveWithObject: true });
    return { width: info.width, buffer: data };
  }));
}

/**
 * A picture for the song's scene, upright and as WebP, one rendering per
 * SCENE_IMAGE_SIZES entry (its longest side), never upscaled: a small picture
 * gets only one. Returns [{ width, height, buffer }], smallest first.
 */
export async function renderSceneImage(buffer) {
  const { autoOrient: { width, height } } = await sharp(buffer).metadata();
  const longest = Math.max(width, height);
  const sizes = [...new Set(SCENE_IMAGE_SIZES.map((size) => Math.min(size, longest)))];
  return Promise.all(sizes.map(async (size) => {
    const { data, info } = await sharp(buffer)
      .autoOrient()
      .resize({ width: size, height: size, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 78 })
      .toBuffer({ resolveWithObject: true });
    return { width: info.width, height: info.height, buffer: data };
  }));
}
