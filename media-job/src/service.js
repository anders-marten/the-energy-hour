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

// The cover in smaller WebP renderings for the Trakks mosaic (playlist
// "coverSet"). The browser takes the smallest that covers the tile at the
// screen's pixel density: a phone tile (about 205 CSS px) needs 480 at 2x and
// 720 at 3x, the open cover (a phone's full width) 720–1080.
export const COVER_VARIANT_WIDTHS = [480, 720, 1080];

// A track's own pictures for the song's scene: the longest side of each WebP
// rendering. The scene takes the smallest that fills the screen.
export const SCENE_IMAGE_SIZES = [1280, 2048];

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
    // Compressed sources are re-encoded too: loudness normalisation changes
    // every sample, so a stream copy is no longer possible. At 256 kbps the
    // extra generation is inaudible, and every track ends up as AAC m4a.
    case "audio/mp4":
    case "audio/x-m4a":
    case "audio/mpeg":
      return { mode: "encode", format: "m4a", contentType: "audio/mp4" };
    default:
      throw new ProcessingError(`Unsupported audio content type: ${contentType}`);
  }
}

// --- Loudness normalisation ------------------------------------------------
//
// One static gain for the whole track (ffmpeg's "volume" filter): the
// master's own dynamics are left alone. The gain reaches the loudness target
// unless that would push the true peak over the ceiling; then the track
// stays quieter than the target. With the limiter (on unless the upload
// opted out), the gain may push the peaks up to LIMITER_ALLOWANCE_DB over
// the ceiling, and a true-peak limiter brings just those peaks back down.

export const LOUDNESS_TARGET_LUFS = -14;
export const TRUE_PEAK_CEILING_DBTP = -1;
// At or below this the measurement is meaningless (EBU R128's absolute
// gate is -70 LUFS, which ebur128 reports for silence): the file is silent
// or has no usable audio.
export const SILENCE_LUFS = -70;
// The encoded file may land this far over the ceiling before it is
// re-encoded; ebur128 reports the peak to 0.1 dB.
export const TRUE_PEAK_TOLERANCE_DB = 0.05;
// Extra headroom taken off on each re-encode, so one retry is usually enough.
export const TRUE_PEAK_RETRY_MARGIN_DB = 0.1;
export const MAX_ENCODE_ATTEMPTS = 3;
// How far the limiter may pull the loudest peaks down (Anders' choice after
// a listening test, 2026-12-05: no audible artefacts at 2 dB).
export const LIMITER_ALLOWANCE_DB = 2;
// The limiter's threshold sits this far below the ceiling: resampling back
// from 4x and the AAC encode add a little to the peaks.
export const LIMITER_HEADROOM_DB = 0.2;

function decibels(value) {
  const number = Number.parseFloat(value);
  return Number.isFinite(number) ? number : -Infinity; // "-inf" for silence
}

/**
 * Reads the summary ffmpeg's ebur128 filter (peak=true) prints at the end of
 * its log: integrated loudness (LUFS), true peak (dBTP, measured on 4x
 * oversampled audio) and loudness range (LU), each to 0.1 dB. Silence reads
 * as -70 LUFS and a -Infinity peak. Same EBU R128 measurement as loudnorm,
 * about seven times faster.
 */
export function parseEbur128Summary(log) {
  const text = String(log);
  const start = text.lastIndexOf("Summary:");
  const summary = start === -1 ? "" : text.slice(start);
  const integrated = summary.match(/Integrated loudness:\s+I:\s+(\S+) LUFS/);
  const peak = summary.match(/True peak:\s+Peak:\s+(\S+) dBFS/);
  const range = summary.match(/Loudness range:\s+LRA:\s+(\S+) LU/);
  if (!integrated || !peak) throw new ProcessingError("Ljudfilen gick inte att mäta: hittade inget användbart ljudspår.");
  return {
    integratedLufs: decibels(integrated[1]),
    truePeakDbtp: decibels(peak[1]),
    loudnessRangeLu: range ? Number.parseFloat(range[1]) : null
  };
}

const roundDb = (value) => Math.round(value * 100) / 100;

/**
 * gainDb = min(target - measured loudness, ceiling - measured true peak + allowance),
 * where allowance is LIMITER_ALLOWANCE_DB with the limiter and 0 without.
 * limiterDbtp is the limiter's threshold when the gain pushes the peaks over
 * the ceiling, and null when no limiting is needed (then no limiter runs).
 * Throws for a silent track, which no gain can fix.
 */
export function planLoudnessGain(measured, {
  targetLufs = LOUDNESS_TARGET_LUFS, ceilingDbtp = TRUE_PEAK_CEILING_DBTP, limiter = false
} = {}) {
  const { integratedLufs, truePeakDbtp } = measured;
  if (!Number.isFinite(integratedLufs) || integratedLufs <= SILENCE_LUFS || !Number.isFinite(truePeakDbtp)) {
    throw new ProcessingError("Ljudfilen är tyst eller saknar ett användbart ljudspår.");
  }
  const toTarget = targetLufs - integratedLufs;
  const toCeiling = ceilingDbtp - truePeakDbtp + (limiter ? LIMITER_ALLOWANCE_DB : 0);
  const gainDb = roundDb(Math.min(toTarget, toCeiling));
  const peakAfterGain = truePeakDbtp + gainDb;
  return {
    gainDb,
    limitedBy: toCeiling < toTarget ? "true-peak" : "loudness",
    limiterDbtp: limiter && peakAfterGain > ceilingDbtp ? roundDb(ceilingDbtp - LIMITER_HEADROOM_DB) : null
  };
}

/**
 * After encoding: null when the encoded true peak is within the ceiling,
 * otherwise the lower gain to re-encode the original with. AAC can add a
 * few tenths of a dB of inter-sample peaks that the source did not have.
 */
export function gainAfterOvershoot(gainDb, encodedTruePeakDbtp, { ceilingDbtp = TRUE_PEAK_CEILING_DBTP } = {}) {
  const overshoot = encodedTruePeakDbtp - ceilingDbtp;
  if (overshoot <= TRUE_PEAK_TOLERANCE_DB) return null;
  return roundDb(gainDb - overshoot - TRUE_PEAK_RETRY_MARGIN_DB);
}

/**
 * The next render after an encode that went over the ceiling, or null when
 * it did not. With the limiter running, its threshold is lowered and the
 * loudness kept; otherwise the gain is lowered (see gainAfterOvershoot).
 */
export function renderAfterOvershoot({ gainDb, limiterDbtp }, encodedTruePeakDbtp, { ceilingDbtp = TRUE_PEAK_CEILING_DBTP } = {}) {
  const overshoot = encodedTruePeakDbtp - ceilingDbtp;
  if (overshoot <= TRUE_PEAK_TOLERANCE_DB) return null;
  if (limiterDbtp !== null) return { gainDb, limiterDbtp: roundDb(limiterDbtp - overshoot - TRUE_PEAK_RETRY_MARGIN_DB) };
  return { gainDb: gainAfterOvershoot(gainDb, encodedTruePeakDbtp, { ceilingDbtp }), limiterDbtp: null };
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

// Only for a cover that has its variants: { coverSet: [{ url, width }] },
// narrowest first.
function coverSet(variants, mediaUrl) {
  if (!Array.isArray(variants) || !variants.length) return {};
  return { coverSet: [...variants].sort((a, b) => a.width - b.width).map(({ key, width }) => ({ url: mediaUrl(key), width })) };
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
export function buildPlaylistEntry(row, mediaBase, lyricsUrl = "", lyricTimes = undefined, images = undefined) {
  const mediaUrl = (key) => (key ? `${mediaBase}/${key}` : "");
  return {
    title: row.title,
    id: row.id,
    slug: row.slug,
    cover: mediaUrl(row.cover_object_key),
    ...coverSet(row.cover_variants, mediaUrl),
    thumbnail: mediaUrl(row.thumbnail_object_key),
    teaser: row.teaser || "",
    story: row.story || "",
    lyrics: lyricsUrl,
    lyricTimes,
    images,
    credits: row.credits || "",
    release: {
      type: orUndefined(row.release_type),
      date: orUndefined(row.release_date),
      label: orUndefined(row.label),
      isrc: orUndefined(row.isrc),
      barcode: orUndefined(row.barcode)
    },
    audio: mediaUrl(row.audio_object_key),
    energy: mediaUrl(row.energy_object_key),
    color: row.cover_color || "",
    duration: Number(row.duration_seconds),
    featured: Boolean(row.featured),
    remixOf: orUndefined(row.remix_of_id),
    links: row.links && typeof row.links === "object" ? row.links : {}
  };
}

// --- Derived presentation data: cover colour and energy curve -------------
//
// Both are computed here once, on the server, so every browser gets the same
// result without client-side image sampling or Web Audio (see
// public/playlist.schema.json's "color" and "energy").

function srgbToLinear(channel) {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(value) {
  const c = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
  return c * 255;
}

// OKLab (Björn Ottosson): a perceptual space, so a fixed L gives every cover
// colour the same apparent lightness.
export function rgbToOklab(r, g, b) {
  const lr = srgbToLinear(r), lg = srgbToLinear(g), lb = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  };
}

export function oklabToRgb(L, a, b) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  ];
}

// The panel colour's fixed lightness and maximum chroma: dark enough that
// white text and the accent play button always read on it, saturated
// enough to tell covers apart.
export const COVER_COLOR_LIGHTNESS = 0.34;
export const COVER_COLOR_MAX_CHROMA = 0.09;
const HUE_BINS = 24;
const MIN_PIXEL_CHROMA = 0.03;

function toHex(rgb) {
  return "#" + rgb.map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, "0")).join("");
}

/**
 * Picks the panel colour for a cover from its raw RGB pixels (a small,
 * downscaled copy is enough). The most common colour is often near-black on
 * these night-time covers, so instead the hue with the most saturated
 * pixels wins; its lightness is then fixed and its chroma capped, so every
 * track's panel has the same contrast. A cover with no real colour gives a
 * near-neutral tone.
 */
export function pickCoverColor(pixels, channels = 3) {
  const bins = Array.from({ length: HUE_BINS }, () => ({ weight: 0, a: 0, b: 0, chroma: 0 }));
  let pixelCount = 0;
  for (let i = 0; i + 2 < pixels.length; i += channels) {
    pixelCount += 1;
    const lab = rgbToOklab(pixels[i], pixels[i + 1], pixels[i + 2]);
    const chroma = Math.hypot(lab.a, lab.b);
    if (chroma < MIN_PIXEL_CHROMA || lab.L < 0.12) continue;
    const hue = (Math.atan2(lab.b, lab.a) + 2 * Math.PI) % (2 * Math.PI);
    const bin = bins[Math.floor((hue / (2 * Math.PI)) * HUE_BINS) % HUE_BINS];
    // Saturated pixels count more than barely tinted ones.
    bin.weight += chroma;
    bin.a += lab.a * chroma;
    bin.b += lab.b * chroma;
    bin.chroma += chroma * chroma;
  }
  const best = bins.reduce((top, bin) => (bin.weight > top.weight ? bin : top), bins[0]);
  let hue = 5.2; // a muted violet, close to the site's own panel colour
  let chroma = 0.015;
  if (pixelCount && best.weight / pixelCount > 0.004) {
    hue = Math.atan2(best.b, best.a);
    chroma = Math.min(COVER_COLOR_MAX_CHROMA, best.chroma / best.weight);
  }
  // Reduce chroma until the colour fits inside sRGB.
  for (; chroma > 0; chroma -= 0.005) {
    const rgb = oklabToRgb(COVER_COLOR_LIGHTNESS, chroma * Math.cos(hue), chroma * Math.sin(hue));
    if (rgb.every((c) => c >= -0.5 && c <= 255.5)) return toHex(rgb);
  }
  return toHex(oklabToRgb(COVER_COLOR_LIGHTNESS, 0, 0));
}

// Samples per second in the published energy curve: fine enough for a
// detailed waveform on any screen, about 5 kB for a four-minute track.
export const ENERGY_RATE = 20;
// Modern masters vary by only about 12 dB, so a wider range flattens the
// waveform into a block.
const ENERGY_RANGE_DB = 18;

/**
 * Turns mono 16-bit PCM into the track's energy curve: the loudness (RMS,
 * in dB) of every 1/ENERGY_RATE second, mapped to 0-255 over the loudest
 * ENERGY_RANGE_DB of this track, so quiet and loud masters both use the
 * whole height of the waveform.
 */
export function buildEnergyCurve(samples, sampleRate, rate = ENERGY_RATE) {
  const window = Math.max(1, Math.round(sampleRate / rate));
  const count = Math.ceil(samples.length / window);
  const decibels = new Float64Array(count);
  for (let w = 0; w < count; w += 1) {
    let sum = 0;
    const start = w * window;
    const end = Math.min(samples.length, start + window);
    for (let i = start; i < end; i += 1) sum += samples[i] * samples[i];
    const rms = Math.sqrt(sum / Math.max(1, end - start)) / 32768;
    decibels[w] = rms > 0 ? 20 * Math.log10(rms) : -120;
  }
  // The 98th percentile, not the maximum, so one click does not flatten
  // the rest of the curve.
  const sorted = Array.from(decibels).sort((x, y) => x - y);
  const top = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.98))] : 0;
  const floor = top - ENERGY_RANGE_DB;
  return Uint8Array.from(decibels, (db) => Math.round(Math.min(1, Math.max(0, (db - floor) / ENERGY_RANGE_DB)) * 255));
}

export function encodeEnergyCurve(values, rate = ENERGY_RATE) {
  return JSON.stringify({ version: 1, rate, data: Buffer.from(values).toString("base64") });
}
