import { createHash } from "node:crypto";

// Max audio size is still "fastställa innan implementation" in docs/TRACK_UPLOAD_PLAN.md;
// mirrors the admin upload limit in admin/src/service.js.
export const AUDIO_BITRATE = 256000;
export const DURATION_TOLERANCE_SECONDS = 0.5;

// "Omslag genereras i definierade storlekar" - placeholders until final sizes
// are decided; width-only, aspect ratio preserved, never upscaled. The
// thumbnail is always derived from the same uploaded (or fallback) cover
// image, just resized to its own target width - it is never a separate
// upload (see admin/src/handler.js).
export const IMAGE_TARGET_WIDTH = {
  cover: 1200,
  thumbnail: 300
};

export class ProcessingError extends Error {}

/**
 * Decides how an uploaded audio file's content type should be turned into a
 * published AAC/MP3 file: lossless containers are encoded to AAC-LC, AAC and
 * MP3 sources are remuxed (stream copy) only. See docs/TRACK_UPLOAD_PLAN.md,
 * "Ljud och bildbearbetning", and scripts/encode-audio.py for the macOS
 * precedent this replaces.
 */
export function planAudioAction(contentType) {
  switch (contentType) {
    case "audio/wav":
    case "audio/aiff":
    case "audio/x-aiff":
      return { mode: "encode", format: "m4a", contentType: "audio/mp4" };
    case "audio/mp4":
    case "audio/x-m4a":
      return { mode: "remux", format: "m4a", contentType: "audio/mp4" };
    case "audio/mpeg":
      return { mode: "remux", format: "mp3", contentType: "audio/mpeg" };
    default:
      throw new ProcessingError(`Unsupported audio content type: ${contentType}`);
  }
}

export function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

// Published object names carry a content hash so republishing never
// overwrites or duplicates an identical file (see "Idempotency-key" and
// "Image och state separerade" in docs/TRACK_UPLOAD_PLAN.md).
export function buildMediaObjectKey(trackId, buffer, extension) {
  return `${trackId}-${sha256Hex(buffer).slice(0, 8)}.${extension}`;
}

// Accepts numbers or numeric strings: callers may pass a Postgres `numeric`
// column value, which node-postgres returns as a string to avoid precision loss.
export function durationsMatch(expectedSeconds, actualSeconds, tolerance = DURATION_TOLERANCE_SECONDS) {
  const expected = Number(expectedSeconds);
  const actual = Number(actualSeconds);
  return Number.isFinite(expected) && Number.isFinite(actual) && Math.abs(expected - actual) <= tolerance;
}

// Checks that the MP4/M4A 'moov' atom comes before 'mdat', i.e. the file
// supports fast start / progressive playback without a full download first.
export function isMoovFirst(buffer) {
  const searchWindow = buffer.subarray(0, 4_000_000);
  const moovIndex = searchWindow.indexOf("moov");
  const mdatIndex = searchWindow.indexOf("mdat");
  return moovIndex !== -1 && (mdatIndex === -1 || moovIndex < mdatIndex);
}

function orUndefined(value) {
  return value ? value : undefined;
}

/**
 * Maps a track row (joined with its release and links, see
 * admin/src/handler.js's listTracks query) to a public/playlist.schema.json
 * entry. The site fetches playlist.json and lyrics directly from the media
 * bucket at runtime (see src/app.js), so every URL here must be absolute.
 */
export function buildPlaylistEntry(row, mediaBase) {
  const mediaUrl = (key) => (key ? `${mediaBase}/${key}` : "");
  return {
    title: row.title,
    id: row.id,
    slug: row.slug,
    cover: mediaUrl(row.cover_object_key),
    thumbnail: mediaUrl(row.thumbnail_object_key),
    teaser: row.teaser || "",
    story: row.story || "",
    lyrics: row.lyrics ? mediaUrl(`lyrics/${row.slug}.txt`) : "",
    credits: row.credits || "",
    release: {
      type: orUndefined(row.release_type),
      date: orUndefined(row.release_date),
      label: orUndefined(row.label),
      isrc: orUndefined(row.isrc),
      barcode: orUndefined(row.barcode)
    },
    audio: mediaUrl(row.audio_object_key),
    duration: Number(row.duration_seconds),
    featured: Boolean(row.featured),
    links: row.links && typeof row.links === "object" ? row.links : {}
  };
}
