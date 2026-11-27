import sharp from "sharp";
import { IMAGE_TARGET_WIDTH } from "./service.js";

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
