import { createHash, randomInt, timingSafeEqual, createHmac } from "node:crypto";
import { parseBuffer } from "music-metadata";
import { imageSize } from "image-size";
import { validateLyricTimes } from "../public/lyric-times.js";

export const MAX_BODY_BYTES = 64 * 1024;

// Max audio size is still "fastställa innan implementation" in docs/TRACK_UPLOAD_PLAN.md;
// these are conservative placeholders until a final limit is decided.
// thumbnail and lyrics are no longer user-facing uploads: the thumbnail is
// always derived from the cover by media-job, and lyrics are typed/pasted
// directly into the track's lyrics field (or read from a local .txt file
// client-side) rather than uploaded through this endpoint.
export const MAX_UPLOAD_BYTES = {
  audio: 200 * 1024 * 1024,
  cover: 20 * 1024 * 1024,
  image: 20 * 1024 * 1024
};

const MIN_AUDIO_DURATION_SECONDS = 1;
const MAX_AUDIO_DURATION_SECONDS = 3 * 60 * 60;
const MIN_IMAGE_DIMENSION = 64;
const SUPPORTED_IMAGE_TYPES = ["jpg", "png", "webp"];

export class ValidationError extends Error {}

// Where an artist stands on trakks.org, for the admin's artist list:
// "saved" while its site build is off; once it is on, "published" when
// trakks.org serves the artist's publication marker (the same check as
// build-trakks-directory.js), "publishing" until then, and "unknown" when
// the marker could not be read.
// Why an artist cannot be deleted from the admin, or null when it can:
// The Energy Hour never, a published artist not until unpublishing exists,
// and any artist only once its tracks are gone.
export function artistDeletionRefusal({ slug, name, build_enabled: buildEnabled, track_count: trackCount }) {
  if (slug === "the-energy-hour") return `${name} kan inte tas bort.`;
  if (buildEnabled) return `${name} är publicerad på trakks.org, eller på väg dit, och kan inte tas bort här.`;
  if (trackCount) return `Ta bort ${name}s ${trackCount === 1 ? "låt" : `${trackCount} låtar`} först.`;
  return null;
}

export function artistPublication(buildEnabled, marker) {
  if (!buildEnabled) return "saved";
  if (!marker || marker.error) return "unknown";
  if (marker.status === 404) return "publishing";
  return marker.ok && /^[a-f0-9]{64}$/.test(String(marker.text || "").trim()) ? "published" : "unknown";
}

// Failed passphrase attempts per email in a rolling window, shared across
// all admin function instances through admin_audit.
export const LOGIN_FAILURE_LIMIT = 10;
export const LOGIN_FAILURE_WINDOW_MINUTES = 15;

export function loginThrottled(recentFailures) {
  return Number(recentFailures) >= LOGIN_FAILURE_LIMIT;
}

/**
 * Headers for every admin response. Scaleway Functions add a wildcard
 * Access-Control-Allow-Origin by default; the admin UI and API share one
 * origin and need no CORS, so it is pinned to the admin's own origin.
 * script-src/style-src keep 'unsafe-inline' because admin.html is a single
 * file with an inline <script> and <style>.
 */
// Covers and audio load from media.trakks.org; playlists written before the
// move still name media.the-energy-hour.com, which serves the same bucket.
const MEDIA_ORIGINS = "https://media.trakks.org https://media.the-energy-hour.com";

export function securityHeaders({ adminOrigin, s3Endpoint, mediaOrigin = MEDIA_ORIGINS }) {
  const s3Origin = s3Endpoint ? new URL(s3Endpoint).origin : "";
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    // Covers that media-job has not processed yet are shown from the
    // private upload bucket through a presigned URL (see coverPreviewKey).
    `img-src 'self' blob: data: ${mediaOrigin}${s3Origin ? ` ${s3Origin}` : ""}`,
    `media-src 'self' blob: ${mediaOrigin}`,
    `connect-src 'self'${s3Origin ? ` ${s3Origin}` : ""}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join("; ");
  return {
    "Access-Control-Allow-Origin": adminOrigin,
    Vary: "Origin",
    "Content-Security-Policy": csp,
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "X-Robots-Tag": "noindex, nofollow"
  };
}

/**
 * A track's cover key while it still points at the raw upload: media-job
 * only processes published tracks, so a draft's cover stays under uploads/
 * and a just-published one does until the next media-job run. That bucket
 * is private and not served by the media CDN, so the admin needs a
 * presigned URL to show it. Returns null once the cover is published media.
 */
export function coverPreviewKey(track) {
  const key = track?.cover_object_key;
  return typeof key === "string" && key.startsWith("uploads/") ? key : null;
}

export function constantTimeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

export const SESSION_MS = 8 * 60 * 60 * 1000;

// When a session was issued. Sessions from before iat was added carry only exp.
export function sessionIssuedAt(session) {
  return Number.isFinite(session?.iat) ? session.iat : session.exp - SESSION_MS;
}

export function createSession(secret, userId, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ userId, iat: now, exp: now + SESSION_MS })).toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

export function verifySession(secret, token, now = Date.now()) {
  if (!token) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const expected = createHmac("sha256", secret).update(payload).digest("base64url");
  if (!constantTimeEqual(signature, expected)) return null;
  try {
    const value = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof value.userId === "string" && value.exp > now ? value : null;
  } catch {
    return null;
  }
}

// Kept byte-for-byte identical to scripts/site-content.js's slugify() - see
// the comment in validateTrack() for why it is duplicated rather than
// imported.
function slugify(title) {
  return String(title)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// A track row can exist with nothing but a server-generated id (see
// migration 004) so the admin UI can start an audio upload the instant a
// file is picked, before any metadata is known. validateTrackUpdate is used
// both to apply that first metadata and every later edit: it only
// validates/returns the fields actually present in `input`, so a caller can
// save one field at a time (PATCH semantics), and never requires a title -
// publish-readiness (title + validated audio) is instead checked once, at
// submit time, in handler.js.
// The streaming and reference links a track can have (playlist.json's
// "links"), with the names the admin shows for them.
export const LINK_PLATFORMS = {
  spotify: "Spotify",
  appleMusic: "Apple Music",
  youtube: "YouTube",
  soundcloud: "SoundCloud",
  tidal: "TIDAL",
  musicbrainz: "MusicBrainz"
};

// Single, EP and Album are schema.org's MusicAlbumReleaseType values, as used
// on the track pages. The linked types can also point at another track
// (remixOf): a Remix at its original, a Version at any other version of the
// same song.
export const LINKED_TYPES = ["Remix", "Version"];
export const RELEASE_TYPES = ["Single", "EP", "Album", ...LINKED_TYPES];

// A search for the track to link to as ILIKE patterns: every word has to occur
// somewhere in the title or the artist's name, in any order.
export function searchPatterns(query) {
  return String(query ?? "").normalize("NFC").trim().slice(0, 200).split(/\s+/).filter(Boolean)
    .map((word) => `%${word.replace(/[\\%_]/g, "\\$&")}%`);
}

export function validateTrackUpdate(input) {
  const result = {};
  if (input?.title !== undefined) {
    const title = String(input.title || "").normalize("NFC").trim();
    if (!title || title.length > 200) throw new Error("Ogiltig titel.");
    result.title = title;
    // Falls back to deriving the slug from the title. Must match
    // scripts/site-content.js's slugify() (duplicated here since
    // admin/scripts/package.sh only bundles admin/src and admin/public, not
    // the repo's root scripts/), since the site computes each track's
    // /tracks/<slug>/ URL from its title the same way, independently of
    // what is stored here.
    const explicitSlug = String(input?.slug || "").trim();
    const slug = explicitSlug || slugify(title);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 200) throw new Error("Ogiltig slug.");
    result.slug = slug;
    // Two tracks can easily end up with the same derived slug (same title,
    // or a filename-derived title repeated for a different song - nothing
    // unusual about that from the user's point of view). A slug collision
    // is only resolved automatically (see handler.js's updateTrack) when it
    // was derived here rather than explicitly requested by the caller, so
    // an explicit slug still fails loudly instead of silently renaming it.
    result.slugExplicit = Boolean(explicitSlug);
  }
  if (input?.teaser !== undefined) result.teaser = String(input.teaser || "").normalize("NFC").trim();
  if (input?.story !== undefined) result.story = String(input.story || "").normalize("NFC").trim();
  if (input?.lyrics !== undefined) result.lyrics = String(input.lyrics || "").normalize("NFC").trim();
  if (input?.lyricTimes !== undefined) result.lyricTimes = validateLyricTimes(input.lyricTimes);
  if (input?.credits !== undefined) result.credits = String(input.credits || "").normalize("NFC").trim();
  if (input?.featured !== undefined) result.featured = input.featured === true;
  if (input?.release !== undefined) {
    const raw = input.release && typeof input.release === "object" ? input.release : {};
    const text = (value) => String(value ?? "").normalize("NFC").trim();
    const release = {
      type: text(raw.type),
      date: text(raw.date),
      label: text(raw.label),
      isrc: text(raw.isrc).replace(/[\s-]/g, "").toUpperCase(),
      barcode: text(raw.barcode).replace(/\s/g, "")
    };
    if (release.type && !RELEASE_TYPES.includes(release.type)) throw new Error("Ogiltig releasetyp.");
    if (release.date && !/^\d{4}-\d{2}-\d{2}$/.test(release.date)) throw new Error("Releasedatum ska skrivas ÅÅÅÅ-MM-DD.");
    if (release.label.length > 200) throw new Error("Skivbolaget är för långt.");
    if (release.isrc && !/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(release.isrc)) throw new Error("Ogiltig ISRC.");
    if (release.barcode && !/^\d{8,14}$/.test(release.barcode)) throw new Error("Ogiltig streckkod.");
    result.release = release;
  }
  if (input?.remixOf !== undefined) {
    const id = input.remixOf || null;
    if (id !== null && (typeof id !== "string" || !/^[A-Za-z0-9-]{1,80}$/.test(id))) throw new Error("Ogiltig koppling.");
    if (id && result.release && !LINKED_TYPES.includes(result.release.type)) throw new Error("Bara en remix eller version kan kopplas till en låt.");
    result.remixOf = id;
  }
  if (input?.links !== undefined) {
    const raw = input.links && typeof input.links === "object" ? input.links : {};
    const links = {};
    for (const [platform, value] of Object.entries(raw)) {
      const url = String(value ?? "").trim();
      if (!url) continue;
      if (!LINK_PLATFORMS[platform]) throw new Error(`Okänd länktyp: ${platform}.`);
      let parsed;
      try { parsed = new URL(url); } catch { throw new Error(`Ogiltig länk för ${LINK_PLATFORMS[platform]}.`); }
      // The links are shown on the track pages and in the app, so only
      // https is accepted.
      if (parsed.protocol !== "https:") throw new Error(`Länken för ${LINK_PLATFORMS[platform]} måste börja med https://.`);
      links[platform] = url;
    }
    result.links = links;
  }
  return result;
}

export function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export function assertUploadSize(kind, byteSize) {
  if (!byteSize || byteSize <= 0) throw new ValidationError("Filen är tom.");
  const limit = MAX_UPLOAD_BYTES[kind];
  if (limit && byteSize > limit) throw new ValidationError("Filen är för stor.");
}

// Sniffs the real container/codec from the bytes (not the client-declared
// content type) so a mislabeled or corrupt file is rejected. Also rejects
// anything carrying a video track, since only audio uploads are accepted.
export async function validateAudioBuffer(buffer) {
  let metadata;
  try {
    metadata = await parseBuffer(buffer);
  } catch {
    throw new ValidationError("Ljudfilen kunde inte läsas.");
  }
  const { format } = metadata;
  if (!format.hasAudio) throw new ValidationError("Filen innehåller inget ljud.");
  if (format.hasVideo) throw new ValidationError("Video accepteras inte som ljudfil.");
  const duration = format.duration;
  if (!Number.isFinite(duration) || duration < MIN_AUDIO_DURATION_SECONDS || duration > MAX_AUDIO_DURATION_SECONDS) {
    throw new ValidationError("Ljudfilens längd kunde inte fastställas eller är orimlig.");
  }
  return { durationSeconds: duration };
}

export function validateImageBuffer(buffer) {
  let dimensions;
  try {
    dimensions = imageSize(buffer);
  } catch {
    throw new ValidationError("Bildfilen kunde inte läsas.");
  }
  if (!SUPPORTED_IMAGE_TYPES.includes(dimensions.type)) throw new ValidationError("Bildformatet stöds inte.");
  if (!dimensions.width || !dimensions.height || dimensions.width < MIN_IMAGE_DIMENSION || dimensions.height < MIN_IMAGE_DIMENSION) {
    throw new ValidationError("Bilden är för liten eller saknar giltiga dimensioner.");
  }
  return { width: dimensions.width, height: dimensions.height };
}

// A picture for the song's scene fills the screen, so it needs some size.
const MIN_SCENE_IMAGE_SIDE = 800;

export function validateSceneImage(buffer) {
  const { width, height } = validateImageBuffer(buffer);
  if (Math.max(width, height) < MIN_SCENE_IMAGE_SIDE) {
    throw new ValidationError(`Bilden är för liten för scenen. Den längsta sidan behöver vara minst ${MIN_SCENE_IMAGE_SIDE} pixlar.`);
  }
}

/** The new order of a track's pictures: each of their ids once. */
export function validateImageOrder(input, ids) {
  const order = input?.order;
  if (!Array.isArray(order) || order.length !== ids.length || new Set(order).size !== ids.length || !order.every((id) => ids.includes(id))) {
    throw new ValidationError("Bilderna har ändrats. Ladda om sidan och försök igen.");
  }
  return order;
}

/** The part of a picture that a crop must keep, in whole percent. */
export function validateImageFocus(input) {
  const focus = [input?.x, input?.y];
  if (!focus.every((value) => Number.isInteger(value) && value >= 0 && value <= 100)) {
    throw new ValidationError("Ogiltig punkt i bilden.");
  }
  return focus;
}

export function assertValidUtf8Text(buffer) {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    throw new ValidationError("Lyricsfilen är inte giltig UTF-8-text.");
  }
}

export function randomChallengeCode() {
  return String(randomInt(1000000)).padStart(6, "0");
}

export function challengeHash(secret, challengeId, code) {
  return createHmac("sha256", secret).update("admin-code:" + challengeId + ":" + code).digest("hex");
}

// Places a moved track in its new artist's playlist, which lists the newest
// release first: before the first track released earlier. Tracks without a
// release date are passed over, and a moved track without one goes last.
export function insertByReleaseDate(tracks, entry) {
  const date = entry.release?.date;
  const index = date ? tracks.findIndex((track) => track.release?.date && track.release.date < date) : -1;
  return index === -1 ? [...tracks, entry] : tracks.toSpliced(index, 0, entry);
}
