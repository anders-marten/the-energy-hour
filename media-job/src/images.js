import sharp from "sharp";
import { IMAGE_TARGET_WIDTH, COVER_VARIANT_WIDTHS, pickCoverColor } from "./service.js";

/**
 * Normalizes an uploaded cover/thumbnail image to its defined target width
 * (never upscaling) and re-encodes it as JPEG for a predictable content type.
 */
export async function renderImage(buffer, kind) {
  const targetWidth = IMAGE_TARGET_WIDTH[kind];
  const metadata = await sharp(buffer).metadata();
  const width = metadata.width && metadata.width < targetWidth ? metadata.width : targetWidth;
  const resized = await sharp(buffer)
    .resize({ width, withoutEnlargement: true })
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
