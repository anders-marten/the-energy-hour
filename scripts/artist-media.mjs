export const LEGACY_ARTIST = "the-energy-hour";
// Media is served from media.trakks.org. media.the-energy-hour.com serves the
// same bucket and still appears in playlists written before the move.
export const MEDIA_ORIGIN = "https://media.trakks.org";
export const LEGACY_MEDIA_ORIGIN = "https://media.the-energy-hour.com";
const PLAYLIST_LOCK_KEY = 1000000000000;
const PLAYLIST_LOCK_NAMESPACE = 131;

export function playlistMode() {
  const mode = process.env.TEH_PLAYLIST_MODE ?? "root";
  if (mode !== "root" && mode !== "mirror" && mode !== "prefixed") {
    throw new Error(`Invalid TEH_PLAYLIST_MODE: ${mode}`);
  }
  return mode;
}

export function playlistKey(artistSlug) {
  return artistSlug === LEGACY_ARTIST && playlistMode() !== "prefixed"
    ? "playlist.json"
    : `${artistSlug}/playlist.json`;
}

export function playlistMirrorKey(artistSlug) {
  if (artistSlug !== LEGACY_ARTIST) return null;
  const mode = playlistMode();
  if (mode === "root") return null;
  return mode === "mirror" ? `${LEGACY_ARTIST}/playlist.json` : "playlist.json";
}

export async function writePlaylist(artistSlug, tracks, put) {
  // NFC: an å typed on a Mac can arrive as "a" plus a combining ring, which
  // the web fonts do not cover; composed, it is one ordinary letter.
  const body = (JSON.stringify(tracks, null, 2) + "\n").normalize("NFC");
  await put(playlistKey(artistSlug), body);
  const mirror = playlistMirrorKey(artistSlug);
  if (mirror) await put(mirror, body);
}

export function playlistLock(client, artist, acquire) {
  const operation = acquire ? "pg_advisory_lock" : "pg_advisory_unlock";
  return artist.artist_slug === LEGACY_ARTIST
    ? client.query(`SELECT ${operation}($1::bigint)`, [PLAYLIST_LOCK_KEY])
    : client.query(`SELECT ${operation}($1::int, hashtext($2))`, [PLAYLIST_LOCK_NAMESPACE, artist.artist_id]);
}

export function lyricsLocation(track, existingUrl, mediaBase) {
  const base = new URL(mediaBase);
  const basePath = base.pathname.replace(/\/$/, "");
  const prefix = `${track.artist_slug}/lyrics/`;
  const validKey = (key) => {
    const directory = track.artist_slug === LEGACY_ARTIST && key.startsWith("lyrics/") ? "lyrics/" : prefix;
    return key.startsWith(directory) && /^[a-z0-9_-]+\.txt$/i.test(key.slice(directory.length));
  };

  if (existingUrl) {
    const url = new URL(existingUrl);
    // A lyrics URL from before the move to media.trakks.org names the same
    // object; it is republished on the current base.
    const legacy = url.origin === LEGACY_MEDIA_ORIGIN && base.origin !== LEGACY_MEDIA_ORIGIN;
    const path = legacy ? "" : basePath;
    const key = url.pathname.slice(path.length + 1);
    if ((url.origin !== base.origin && !legacy) || !url.pathname.startsWith(`${path}/`) || !validKey(key)) {
      throw new Error(`Invalid published lyrics URL for track ${track.id}`);
    }
    return { key, url: legacy ? `${mediaBase.replace(/\/$/, "")}/${key}` : existingUrl };
  }

  const key = track.lyrics_object_key || (track.lyrics
    ? track.artist_slug === LEGACY_ARTIST && playlistMode() !== "prefixed" ? `lyrics/${track.slug}.txt` : `${prefix}${track.id}.txt`
    : "");
  if (key && !validKey(key)) throw new Error(`Invalid lyrics key for track ${track.id}`);
  return { key, url: key ? `${mediaBase.replace(/\/$/, "")}/${key}` : "" };
}

// When each line of the lyrics is sung, in seconds, for the playlist: one
// time per sung line of the lyrics file (no blank lines or [headings]). Only
// approved times, and only for the audio they were made for; otherwise
// undefined, which leaves them out of the entry.
export function publishedLyricTimes(row) {
  const times = row.lyric_times;
  if (!row.lyrics || times?.approved !== true || !times.lines?.length) return undefined;
  if (times.audio && times.audio !== row.audio_object_key) return undefined;
  return times.lines.map(({ at }) => at);
}

// The most pictures of its own a track can have in the song's scene.
export const MAX_SCENE_IMAGES = 6;

// Runs a query on energy_hour.track_image. Null while the database does not
// have the table yet (025_track_images.sql), so that tracks can still be
// listed and published then.
export async function queryTrackImages(client, sql, values) {
  try {
    return (await client.query(sql, values)).rows;
  } catch (error) {
    if (error.code === "42P01") return null;
    throw error;
  }
}

// A track's own pictures for the playlist ("images"), in order: where a crop
// must look (percent) and the renderings media-job has made, smallest first.
// Undefined without any, which leaves them out of the entry.
export async function publishedImages(client, trackId, mediaBase) {
  const rows = await queryTrackImages(client,
    `SELECT focus_x, focus_y, variants FROM energy_hour.track_image
     WHERE track_id=$1 AND state='ready' ORDER BY position, created_at, id LIMIT ${MAX_SCENE_IMAGES}`, [trackId]);
  if (!rows?.length) return undefined;
  const base = mediaBase.replace(/\/$/, "");
  return rows.map(({ focus_x: x, focus_y: y, variants }) => ({
    x, y, set: variants.map(({ key, width, height }) => ({ url: `${base}/${key}`, width, height }))
  }));
}

const GITHUB_REPOSITORY = "anders-marten/the-energy-hour";
const SIGNAL_TIMEOUT_MS = 4000;

// Tells GitHub Actions to rebuild the pages made from the published data, so
// nothing has to poll for changes. Note what changed right after it is
// written, and send once when the request or job run is done:
// - content(): a playlist, lyrics or an artist's profile. Starts deploy.yml,
//   which builds only the artists whose published data differs.
// - artists(): an artist was switched on or off. Starts media-policy.yml
//   first, which grants a new artist its media prefix and then starts the
//   same build.
// Sending never throws: the change itself is saved, and the nightly run picks
// up whatever a lost signal left behind. Without a token (locally) it does
// nothing. Runs started in quick succession queue up as one (see the
// workflows' concurrency groups), so signals need no delay of their own.
export function createBuildSignal({ token = () => process.env.BUILD_SIGNAL_TOKEN, fetchImpl = (...args) => fetch(...args) } = {}) {
  let pending = null;
  return {
    content() { pending ||= "content"; },
    artists() { pending = "artists"; },
    async send() {
      const kind = pending;
      // Cleared before sending, so a change made meanwhile is sent again.
      pending = null;
      const secret = token();
      if (!kind || !secret) return false;
      const [workflow, inputs] = kind === "artists" ? ["media-policy.yml", { rebuild: "true" }] : ["deploy.yml", { content_only: "true" }];
      let failure;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          const response = await fetchImpl(`https://api.github.com/repos/${GITHUB_REPOSITORY}/actions/workflows/${workflow}/dispatches`, {
            method: "POST",
            headers: {
              Accept: "application/vnd.github+json",
              Authorization: `Bearer ${secret}`,
              "Content-Type": "application/json",
              "User-Agent": "trakks-build-signal",
              "X-GitHub-Api-Version": "2022-11-28"
            },
            body: JSON.stringify({ ref: "main", inputs }),
            signal: AbortSignal.timeout(SIGNAL_TIMEOUT_MS)
          });
          if (response.ok) return true;
          failure = `GitHub returned ${response.status}`;
          // A refused token or an unknown workflow will not get better.
          if (response.status < 500) break;
        } catch (error) {
          failure = error.message;
        }
      }
      console.error(`Could not start ${workflow}; the nightly run will pick the change up. ${failure}`);
      return false;
    }
  };
}
