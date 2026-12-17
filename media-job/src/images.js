import sharp from "sharp";
import { IMAGE_TARGET_WIDTH, COVER_VARIANT_WIDTHS, SCENE_IMAGE_SIZES, pickCoverColor } from "./service.js";

/**
 * Normalizes an uploaded cover/thumbnail image to its defined target width
 * (never upscaling) and re-encodes it as JPEG for a predictable content type.
 * A photo that says how it was held is turned upright first; that note, and
 * where it was taken, do not follow along.
 */
export async function renderImage(buffer, kind) {
  const resized = await sharp(buffer)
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
 */
export async function renderCoverVariants(buffer) {
  const { width: sourceWidth } = await sharp(buffer).metadata();
  const widths = [...new Set(COVER_VARIANT_WIDTHS.map((width) => Math.min(width, sourceWidth)))];
  return Promise.all(widths.map(async (width) => {
    const { data, info } = await sharp(buffer)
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
