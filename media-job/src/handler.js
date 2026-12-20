import { existsSync } from "node:fs";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { S3Client, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { planAudioAction, buildMediaObjectKey, durationsMatch, isMoovFirst, buildPlaylistEntry, buildEnergyCurve, encodeEnergyCurve, pickCoverColor, ProcessingError } from "./service.js";
import { probeDurationSeconds, decodeMonoPcm, ENERGY_SAMPLE_RATE } from "./ffmpeg.js";
import { renderNormalizedAudio } from "./loudness.js";
import { renderImage, renderCoverVariants, renderSceneImage, coverColor } from "./images.js";
import { generateFallbackCover } from "./fallback-cover.js";
import { validatePlaylistEntry } from "./playlist-validation.js";

const BATCH_SIZE = Number(process.env.MEDIA_JOB_BATCH_SIZE || 5);
const MEDIA_PUBLIC_BASE = process.env.MEDIA_JOB_PUBLIC_BASE_URL || "https://media.trakks.org";
const { LEGACY_ARTIST, playlistKey, playlistLock, playlistMirrorKey, lyricsLocation, publishedImages, publishedLyricTimes, queryTrackImages, writePlaylist, createBuildSignal } = await import(
  existsSync(new URL("./artist-media.mjs", import.meta.url)) ? "./artist-media.mjs" : "../../scripts/artist-media.mjs"
);

// Starts a rebuild of the pages when a run has published something.
const buildSignal = createBuildSignal();

function required(name) {
  if (!process.env[name]) throw new Error(`${name} is not set.`);
  return process.env[name];
}

function getPool() {
  return new pg.Pool({
    connectionString: required("MEDIA_JOB_DATABASE_URL"),
    ssl: process.env.MEDIA_JOB_DATABASE_SSL === "off" ? false : {
      rejectUnauthorized: true,
      ...(process.env.MEDIA_JOB_DATABASE_CA ? { ca: process.env.MEDIA_JOB_DATABASE_CA.replace(/\\n/g, "\n") } : {})
    },
    max: 2
  });
}

function getS3() {
  return new S3Client({
    region: required("MEDIA_JOB_S3_REGION"),
    endpoint: required("MEDIA_JOB_S3_ENDPOINT"),
    forcePathStyle: true,
    credentials: {
      accessKeyId: required("MEDIA_JOB_S3_ACCESS_KEY"),
      secretAccessKey: required("MEDIA_JOB_S3_SECRET_KEY")
    }
  });
}

// Best-effort notification for the single owner/admin when processing fails
// after a track was already published in its "bearbetning pågår" state (see
// docs/TRACK_UPLOAD_PLAN.md, "Ljud och bildbearbetning") - it is never
// allowed to throw, since a notification failure must not also fail the
// processing run itself.
async function sendFailureEmail(track, reason) {
  try {
    const to = process.env.MEDIA_JOB_NOTIFY_EMAIL;
    if (!to) return;
    // Locally, MEDIA_JOB_TEM_SECRET_KEY is never set (only production has it,
    // via Terraform), mirroring admin/src/handler.js's sendEmail().
    if (!process.env.MEDIA_JOB_TEM_SECRET_KEY) {
      console.log(`[local dev] would email ${to}: processing failed for "${track.title}" (${track.id}): ${reason}`);
      return;
    }
    const projectId = required("MEDIA_JOB_TEM_PROJECT_ID");
    const secret = required("MEDIA_JOB_TEM_SECRET_KEY");
    const from = required("MEDIA_JOB_TEM_FROM");
    const region = process.env.MEDIA_JOB_TEM_REGION || "fr-par";
    const response = await fetch(`https://api.scaleway.com/transactional-email/v1alpha1/regions/${region}/emails`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Auth-Token": secret },
      body: JSON.stringify({
        project_id: projectId,
        from: { name: "The Energy Hour", email: from },
        to: [{ name: to, email: to }],
        subject: `Bearbetningen misslyckades: ${track.title}`,
        text: `Låten "${track.title}" (${track.id}) kunde inte bearbetas: ${reason}\n\nDen visas fortfarande som "bearbetning pågår" på sajten tills du åtgärdar felet och laddar upp på nytt.`,
        html: `<p>Låten <strong>${track.title}</strong> (${track.id}) kunde inte bearbetas: ${reason}</p><p>Den visas fortfarande som "bearbetning pågår" på sajten tills du åtgärdar felet och laddar upp på nytt.</p>`
      }),
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) console.error(`TEM returned ${response.status} for the failure notification email`);
  } catch (error) {
    console.error("Could not send failure notification email", error);
  }
}

async function downloadObject(s3, bucket, key) {
  const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const bytes = await object.Body.transformToByteArray();
  return Buffer.from(bytes);
}

// Publishing is idempotent: an object is only written if it is not already
// there, since the key is content-addressed (see buildMediaObjectKey).
async function publishIfMissing(s3, bucket, key, buffer, contentType) {
  const exists = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key })).then(() => true, () => false);
  if (exists) return;
  await s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: buffer,
    ContentType: contentType,
    CacheControl: "public, max-age=86400, immutable"
  }));
}

async function findCandidateTracks(pool) {
  const { rows } = await pool.query(
    `SELECT t.id, t.title, t.duration_seconds, t.audio_object_key, t.energy_object_key,
       t.cover_object_key, t.thumbnail_object_key, artist.slug AS artist_slug, artist.name AS artist_name
     FROM energy_hour.track t JOIN energy_hour.artist artist ON artist.id=t.artist_id
     WHERE status = 'uploaded'
       -- Gate on the admin's explicit "Publicera" (see admin/src/handler.js's
       -- submitTrack), not just a validated upload: without this, every
       -- validated audio upload would be processed and published the
       -- moment this job next runs, even mid-edit.
       AND submitted_at IS NOT NULL
       -- A new track waits for its audio; a published one is queued again
       -- by a new audio file or cover (see validateUpload in the admin).
       AND EXISTS (
         SELECT 1 FROM energy_hour.track_upload u
         WHERE u.track_id = t.id AND u.kind IN ('audio', 'cover') AND u.state = 'validated'
       )
     ORDER BY t.created_at ASC
     LIMIT $1`,
    [BATCH_SIZE]
  );
  return rows;
}

// The uploads this run processes: per kind the newest, which replaces any
// older one still waiting. All of them are marked processed (or failed)
// together, by id, so an upload validated during the run waits for the next.
async function loadValidatedUploads(client, trackId) {
  const { rows } = await client.query(
    // limiter via to_jsonb: a database without 018_upload_limiter.sql yet
    // gives null (limiter on) instead of failing the query.
    `SELECT id, kind, object_key, content_type, to_jsonb(u)->'limiter' AS limiter
     FROM energy_hour.track_upload u
     WHERE track_id = $1 AND state = 'validated'
     ORDER BY created_at ASC`,
    [trackId]
  );
  return { ...Object.fromEntries(rows.map((row) => [row.kind, row])), ids: rows.map((row) => row.id) };
}

// Media that is already live, as opposed to a key that still points at the
// upload itself (see validateUpload in the admin).
function publishedKey(key) {
  return key && !key.startsWith("uploads/") ? key : null;
}

// The original upload stays untouched in the source bucket; only the
// published file is loudness-normalised (see loudness.js).
async function processAudio(s3, sourceBucket, targetBucket, trackId, upload, title, expectedDuration, tempDir) {
  const plan = planAudioAction(upload.content_type);
  const sourcePath = path.join(tempDir, "source");
  const targetPath = path.join(tempDir, `target.${plan.format}`);
  const downloadStart = performance.now();
  await writeFile(sourcePath, await downloadObject(s3, sourceBucket, upload.object_key));
  const downloadMs = Math.round(performance.now() - downloadStart);
  let report;
  try {
    report = await renderNormalizedAudio(sourcePath, targetPath, { ...plan, title, limiter: upload.limiter !== false });
  } catch (error) {
    if (error?.report) error.report.timingsMs.download = downloadMs;
    throw error;
  }
  report.timingsMs.download = downloadMs;
  console.log(JSON.stringify({ event: "audio-normalised", trackId, report }));

  const renderedDuration = await probeDurationSeconds(targetPath);
  if (!durationsMatch(expectedDuration, renderedDuration)) {
    throw new ProcessingError(`Encoded duration ${renderedDuration.toFixed(2)}s differs from the original ${Number(expectedDuration).toFixed(2)}s.`);
  }
  const buffer = await readFile(targetPath);
  if (plan.format === "m4a" && !isMoovFirst(buffer)) {
    throw new ProcessingError("Encoded audio does not have a fast-start moov atom.");
  }

  const key = buildMediaObjectKey(trackId, buffer, plan.format);
  await publishIfMissing(s3, targetBucket, key, buffer, plan.contentType);
  return { key, path: targetPath, report };
}

// Publishes the track's energy curve (see buildEnergyCurve in service.js),
// which the player draws as its waveform seek bar.
async function publishEnergy(s3, targetBucket, trackId, audioPath) {
  const curve = buildEnergyCurve(await decodeMonoPcm(audioPath), ENERGY_SAMPLE_RATE);
  if (!curve.length) throw new ProcessingError("The energy curve is empty.");
  const body = Buffer.from(encodeEnergyCurve(curve));
  const key = buildMediaObjectKey(`${trackId}-energy`, body, "json");
  await publishIfMissing(s3, targetBucket, key, body, "application/json");
  return key;
}

async function processImage(s3, sourceBucket, targetBucket, trackId, upload, kind, rights = null) {
  const source = await downloadObject(s3, sourceBucket, upload.object_key);
  const rendered = await renderImage(source, kind, rights);
  const key = buildMediaObjectKey(`${trackId}-${kind}`, rendered.buffer, "jpg");
  await publishIfMissing(s3, targetBucket, key, rendered.buffer, rendered.contentType);
  return { key, buffer: rendered.buffer };
}

// Whose picture a cover is, written into its files (see coverXmp in images.js).
const coverRights = (track) => ({ title: track.title, artist: track.artist_name });

// The cover's WebP renderings for the Trakks mosaic (playlist "coverSet"),
// as stored in track.cover_variants: [{ key, width }].
async function publishCoverVariants(s3, targetBucket, mediaId, coverBuffer, rights) {
  const variants = [];
  for (const { width, buffer } of await renderCoverVariants(coverBuffer, rights)) {
    const key = buildMediaObjectKey(`${mediaId}-cover-${width}w`, buffer, "webp");
    await publishIfMissing(s3, targetBucket, key, buffer, "image/webp");
    variants.push({ key, width });
  }
  return variants;
}

// Covers are not mandatory for a track to become 'ready' (see
// docs/TRACK_UPLOAD_PLAN.md step 5): a generated placeholder stands in
// until a real cover is uploaded or GitHub issue #1 (AI-generated covers)
// is done.
async function processFallbackImage(s3, targetBucket, trackId, title, kind) {
  const source = await generateFallbackCover(title);
  const rendered = await renderImage(source, kind);
  const key = buildMediaObjectKey(`${trackId}-${kind}`, rendered.buffer, "jpg");
  await publishIfMissing(s3, targetBucket, key, rendered.buffer, rendered.contentType);
  return { key, buffer: rendered.buffer };
}

// Keeps the loudness measurements, gain and timings of an audio upload
// for debugging (see loudness.js and 017_audio_processing_report.sql).
async function saveAudioReport(client, upload, report) {
  if (!upload || !report) return;
  await client.query(
    "UPDATE energy_hour.track_upload SET audio_processing=$1 WHERE id=$2",
    [JSON.stringify(report), upload.id]
  );
}

async function processTrack(pool, s3, sourceBucket, targetBucket, track) {
  const lockClient = await pool.connect();
  const { rows: [{ locked }] } = await lockClient.query("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [track.id]);
  if (!locked) {
    lockClient.release();
    return { id: track.id, skipped: true };
  }

  let tempDir;
  let uploads = { ids: [] };
  let audioReport = null;
  try {
    uploads = await loadValidatedUploads(lockClient, track.id);
    // A published track that only gets a new cover keeps its audio and
    // energy curve as they are.
    const liveAudio = publishedKey(track.audio_object_key);
    if (!uploads.audio && !liveAudio) throw new ProcessingError("No validated audio upload found.");

    tempDir = await mkdtemp(path.join(tmpdir(), "media-job-"));
    const mediaId = `${track.artist_slug}/${track.id}`;
    let audioKey = liveAudio;
    let energyKey = track.energy_object_key;
    if (uploads.audio) {
      const audio = await processAudio(s3, sourceBucket, targetBucket, mediaId, uploads.audio, track.title, Number(track.duration_seconds), tempDir);
      audioKey = audio.key;
      audioReport = audio.report;
      energyKey = await publishEnergy(s3, targetBucket, mediaId, audio.path);
    }

    let cover = null;
    if (uploads.cover) {
      cover = await processImage(s3, sourceBucket, targetBucket, mediaId, uploads.cover, "cover", coverRights(track));
    } else if (!track.cover_object_key) {
      cover = await processFallbackImage(s3, targetBucket, mediaId, track.title, "cover");
    }

    let thumbnail = null;
    if (uploads.cover) {
      // Derived from the same uploaded cover image, just resized to the
      // thumbnail's own target width - not a separate upload (see
      // docs/TRACK_UPLOAD_PLAN.md, "Uploadflödet").
      thumbnail = await processImage(s3, sourceBucket, targetBucket, mediaId, uploads.cover, "thumbnail");
    } else if (!track.thumbnail_object_key) {
      thumbnail = await processFallbackImage(s3, targetBucket, mediaId, track.title, "thumbnail");
    }

    const color = await coverColor(cover ? cover.buffer : await downloadObject(s3, targetBucket, track.cover_object_key));
    // A new cover gets new variants; otherwise they stay (or the backfill
    // makes them once the track is published).
    const variants = cover ? await publishCoverVariants(s3, targetBucket, mediaId, cover.buffer, coverRights(track)) : null;

    await lockClient.query("BEGIN");
    await lockClient.query(
      "UPDATE energy_hour.track_upload SET state='processed', updated_at=now() WHERE id = ANY($1)",
      [uploads.ids]
    );
    // In a savepoint: a database without the audio_processing column yet
    // (017 not applied) must not stop the track from being published.
    await lockClient.query("SAVEPOINT audio_report");
    await saveAudioReport(lockClient, uploads.audio, audioReport).catch(async (saveError) => {
      await lockClient.query("ROLLBACK TO SAVEPOINT audio_report");
      console.error(`Could not save the audio report for track ${track.id}`, saveError);
    });
    // An upload validated while this run worked stays queued for the next.
    await lockClient.query(
      `UPDATE energy_hour.track SET
         audio_object_key = $1,
         cover_object_key = coalesce($2, cover_object_key),
         thumbnail_object_key = coalesce($3, thumbnail_object_key),
         energy_object_key = $5,
         cover_color = $6,
         cover_variants = coalesce($7::jsonb, cover_variants),
         status = CASE WHEN EXISTS (
           SELECT 1 FROM energy_hour.track_upload u WHERE u.track_id = $4 AND u.state = 'validated'
         ) THEN 'uploaded' ELSE 'ready' END,
         failure_reason = NULL,
         updated_at = now()
       WHERE id = $4`,
      [audioKey, cover?.key ?? null, thumbnail?.key ?? null, track.id, energyKey, color, variants && JSON.stringify(variants)]
    );
    await lockClient.query(
      "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'process-track',$2)",
      [randomUUID(), track.id]
    );
    await lockClient.query("COMMIT");
    return { id: track.id, ok: true };
  } catch (error) {
    await lockClient.query("ROLLBACK").catch(() => {});
    // An unexpected error keeps its own message (shortened) so the admin's
    // jobs view can show what went wrong without the job's logs.
    const detail = String(error?.message || error || "").replace(/\s+/g, " ").trim().slice(0, 500);
    const reason = error instanceof ProcessingError ? error.message
      : detail ? `Bearbetningen misslyckades: ${detail}` : "Bearbetningen misslyckades.";
    if (!(error instanceof ProcessingError)) console.error(`Processing failed for track ${track.id}`, error);
    await lockClient.query(
      "UPDATE energy_hour.track SET status='failed', failure_reason=$1, updated_at=now() WHERE id=$2",
      [reason, track.id]
    );
    // Not retried as is: a new upload queues the track again.
    await lockClient.query(
      "UPDATE energy_hour.track_upload SET state='failed', failure_reason=$1, updated_at=now() WHERE id = ANY($2)",
      [reason, uploads.ids]
    );
    await saveAudioReport(lockClient, uploads.audio, error?.report).catch((saveError) => {
      console.error(`Could not save the audio report for track ${track.id}`, saveError);
    });
    // The track stays visible on the site, in its "bearbetning pågår" state
    // (submitTrack already published a stub for it - see
    // admin/src/handler.js), since there is no owner-approved "unpublish"
    // step; the owner is emailed instead so they can re-upload or fix it.
    await sendFailureEmail(track, reason);
    await lockClient.query(
      "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'process-track-failed',$2)",
      [randomUUID(), track.id]
    );
    return { id: track.id, ok: false, reason };
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    await lockClient.query("SELECT pg_advisory_unlock(hashtext($1))", [track.id]).catch(() => {});
    lockClient.release();
  }
}

// Tracks published before the energy curve, cover colour and cover variants
// existed (or whose derivation failed) get them here, from their already
// published audio and cover, without re-encoding the audio. The row goes back to 'ready' so
// publishReadyTracks rewrites its playlist entry in the same run; its
// published_at is kept. A track that fails is skipped for a day (see the
// 'derive-failed' audit row) instead of retried on every tick, and is never
// marked 'failed', since it is live and playable without this data.
async function findBackfillTracks(pool, limit) {
  if (limit <= 0) return [];
  const { rows } = await pool.query(
    `SELECT t.id, t.title, t.audio_object_key, t.cover_object_key, t.thumbnail_object_key,
       t.energy_object_key, t.cover_variants, artist.slug AS artist_slug, artist.name AS artist_name
     FROM energy_hour.track t JOIN energy_hour.artist artist ON artist.id=t.artist_id
     WHERE status = 'published'
       AND audio_object_key IS NOT NULL
       AND (cover_color IS NULL OR energy_object_key IS NULL
            OR (cover_variants IS NULL AND cover_object_key IS NOT NULL))
       AND NOT EXISTS (
         SELECT 1 FROM energy_hour.admin_audit a
         WHERE a.track_id = t.id AND a.action = 'derive-failed' AND a.created_at > now() - interval '1 day'
       )
     ORDER BY t.created_at ASC
     LIMIT $1`,
    [limit]
  );
  return rows;
}

async function backfillTrack(pool, s3, targetBucket, track) {
  const lockClient = await pool.connect();
  const { rows: [{ locked }] } = await lockClient.query("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [track.id]);
  if (!locked) {
    lockClient.release();
    return { id: track.id, skipped: true };
  }
  let tempDir;
  try {
    let energyKey = track.energy_object_key;
    if (!energyKey) {
      tempDir = await mkdtemp(path.join(tmpdir(), "media-job-"));
      const audioPath = path.join(tempDir, path.basename(track.audio_object_key));
      await writeFile(audioPath, await downloadObject(s3, targetBucket, track.audio_object_key));
      energyKey = await publishEnergy(s3, targetBucket, `${track.artist_slug}/${track.id}`, audioPath);
    }
    const imageKey = track.cover_object_key || track.thumbnail_object_key;
    const image = imageKey ? await downloadObject(s3, targetBucket, imageKey) : null;
    const color = image ? await coverColor(image) : pickCoverColor([]);
    const variants = track.cover_object_key && !track.cover_variants
      ? await publishCoverVariants(s3, targetBucket, `${track.artist_slug}/${track.id}`, image, coverRights(track))
      : null;
    await lockClient.query(
      `UPDATE energy_hour.track SET energy_object_key=$1, cover_color=$2,
         cover_variants=coalesce($4::jsonb, cover_variants), status='ready', updated_at=now()
       WHERE id=$3 AND status='published'`,
      [energyKey, color, track.id, variants && JSON.stringify(variants)]
    );
    await lockClient.query(
      "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'derive-track',$2)",
      [randomUUID(), track.id]
    );
    return { id: track.id, ok: true, derived: true };
  } catch (error) {
    console.error(`Deriving colour and energy failed for track ${track.id}`, error);
    await lockClient.query(
      "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'derive-failed',$2)",
      [randomUUID(), track.id]
    ).catch(() => {});
    // Not ok:false: the track itself is fine, so this must not fail the run.
    return { id: track.id, derived: false };
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    await lockClient.query("SELECT pg_advisory_unlock(hashtext($1))", [track.id]).catch(() => {});
    lockClient.release();
  }
}

// The pictures for the song's scene that wait for their renderings. Like a
// cover, a picture waits until its track is published.
async function findWaitingImages(pool) {
  return await queryTrackImages(pool,
    `SELECT i.id, i.track_id, i.upload_key, artist.slug AS artist_slug
     FROM energy_hour.track_image i
     JOIN energy_hour.track t ON t.id=i.track_id
     JOIN energy_hour.artist artist ON artist.id=t.artist_id
     WHERE i.state='validated' AND t.submitted_at IS NOT NULL
     ORDER BY i.created_at ASC LIMIT $1`, [BATCH_SIZE]) || [];
}

// Renders one track's waiting pictures. They do not touch the track itself: a
// broken one only fails for itself. The published track goes back to 'ready',
// so that publishReadyTracks rewrites its entry in the same run.
async function processTrackImages(pool, s3, sourceBucket, targetBucket, trackId, images) {
  const client = await pool.connect();
  const { rows: [{ locked }] } = await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [trackId]);
  if (!locked) {
    client.release();
    return [{ id: trackId, skipped: true }];
  }
  const results = [];
  try {
    for (const image of images) {
      try {
        const source = await downloadObject(s3, sourceBucket, image.upload_key);
        const variants = [];
        for (const { width, height, buffer } of await renderSceneImage(source)) {
          const key = buildMediaObjectKey(`${image.artist_slug}/${trackId}-scene-${image.id.slice(0, 8)}-${Math.max(width, height)}`, buffer, "webp");
          await publishIfMissing(s3, targetBucket, key, buffer, "image/webp");
          variants.push({ key, width, height });
        }
        await client.query(
          "UPDATE energy_hour.track_image SET variants=$1, state='ready', failure_reason=NULL, updated_at=now() WHERE id=$2",
          [JSON.stringify(variants), image.id]
        );
        results.push({ id: trackId, image: image.id, ok: true });
      } catch (error) {
        console.error(`Processing picture ${image.id} of track ${trackId} failed`, error);
        await client.query(
          "UPDATE energy_hour.track_image SET state='failed', failure_reason='Bilden kunde inte bearbetas.', updated_at=now() WHERE id=$1",
          [image.id]
        );
        // Not ok:false: the track itself is fine, so this must not fail the run.
        results.push({ id: trackId, image: image.id, rendered: false });
      }
    }
    if (results.some((result) => result.ok)) {
      await client.query("UPDATE energy_hour.track SET status='ready', updated_at=now() WHERE id=$1 AND status='published'", [trackId]);
    }
    return results;
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext($1))", [trackId]).catch(() => {});
    client.release();
  }
}

async function putPlaylist(s3, bucket, key, body) {
  await s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: body,
    ContentType: "application/json; charset=utf-8",
    CacheControl: "no-cache"
  }));
  buildSignal.content();
}

async function readPlaylist(s3, bucket, key) {
  try {
    const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return object.Body.transformToString();
  } catch (error) {
    if (error.name === "NoSuchKey" || error.Code === "NoSuchKey") return null;
    throw error;
  }
}

// Repair an interrupted mirror write even when there are no ready tracks.
// Run under the same lock as writes so a repair cannot copy a stale version.
async function reconcileLegacyPlaylist(pool, s3, bucket) {
  const mirror = playlistMirrorKey(LEGACY_ARTIST);
  if (!mirror) return;
  const artist = { artist_slug: LEGACY_ARTIST };
  const client = await pool.connect();
  try {
    await playlistLock(client, artist, true);
    const key = playlistKey(LEGACY_ARTIST);
    const source = await readPlaylist(s3, bucket, key);
    if (source === null && key === "playlist.json") return;
    if (source === null || !Array.isArray(JSON.parse(source))) {
      throw new Error(`Invalid or missing authoritative playlist: ${key}`);
    }
    if (source !== await readPlaylist(s3, bucket, mirror)) {
      await putPlaylist(s3, bucket, mirror, source);
    }
  } finally {
    await playlistLock(client, artist, false).catch(() => {});
    client.release();
  }
}

async function loadReadyTrackRows(client, ids = null) {
  const { rows } = await client.query(`
    SELECT t.*, artist.slug AS artist_slug,
      coalesce((SELECT json_object_agg(platform,url) FROM energy_hour.track_link l WHERE l.track_id=t.id),'{}'::json) AS links,
      r.release_type, r.release_date, r.label, r.isrc, r.barcode
    FROM energy_hour.track t
    JOIN energy_hour.artist artist ON artist.id=t.artist_id
    LEFT JOIN energy_hour.track_release r ON r.track_id = t.id
    WHERE t.status = 'ready' AND ($2::text[] IS NULL OR t.id = ANY($2))
    ORDER BY t.created_at ASC
    LIMIT $1`, [BATCH_SIZE, ids]);
  return rows;
}

// Both writers serialize the read, lyrics write and playlist update per artist.
async function publishReadyTracks(pool, s3, targetBucket) {
  const rows = await loadReadyTrackRows(pool);
  const results = [];
  for (const group of Map.groupBy(rows, (row) => row.artist_id).values()) {
    results.push(...await publishArtistTracks(pool, s3, targetBucket, group));
  }
  return results;
}

async function publishArtistTracks(pool, s3, targetBucket, candidates) {
  const artist = candidates[0];
  const lockClient = await pool.connect();
  try {
    await playlistLock(lockClient, artist, true);
    const rows = await loadReadyTrackRows(lockClient, candidates.map((row) => row.id));
    if (!rows.length) return [];
    const key = playlistKey(artist.artist_slug);
    const source = await readPlaylist(s3, targetBucket, key);
    if (source === null && key === `${LEGACY_ARTIST}/playlist.json`) {
      throw new Error(`Missing authoritative playlist: ${key}`);
    }
    const tracks = source === null ? [] : JSON.parse(source);
    if (!Array.isArray(tracks)) throw new Error(`Invalid playlist: ${key}`);
    const newEntries = [];
    const byId = new Map(tracks.map((entry) => [entry.id, entry]));
    const results = [];
    const failedIds = [];

    for (const row of rows) {
      try {
        const lyrics = lyricsLocation(row, byId.get(row.id)?.lyrics, MEDIA_PUBLIC_BASE);
        const entry = buildPlaylistEntry(row, MEDIA_PUBLIC_BASE, lyrics.url, publishedLyricTimes(row),
          await publishedImages(lockClient, row.id, MEDIA_PUBLIC_BASE));
        const validationErrors = validatePlaylistEntry(entry, MEDIA_PUBLIC_BASE);
        if (validationErrors.length) {
          // Per docs/TRACK_UPLOAD_PLAN.md: "Validering mot playlist.schema.json
          // innan något publiceras." A validation error is a data problem, not a
          // transient one, so the track is marked 'failed' (not retried as-is
          // by the next cron tick) rather than just skipped.
          console.error(`Playlist entry for track ${row.id} failed schema validation`, validationErrors);
          failedIds.push({ id: row.id, reason: `Ogiltig metadata: ${validationErrors.join("; ")}` });
          results.push({ id: row.id, ok: false, reason: "Ogiltig metadata, se failure_reason." });
          continue;
        }
        if (row.lyrics) {
          await s3.send(new PutObjectCommand({
            Bucket: targetBucket,
            Key: lyrics.key,
            Body: row.lyrics,
            ContentType: "text/plain; charset=utf-8",
            CacheControl: "no-cache"
          }));
        }
        if (lyrics.key && lyrics.key !== row.lyrics_object_key) {
          await lockClient.query("UPDATE energy_hour.track SET lyrics_object_key=$1 WHERE id=$2", [lyrics.key, row.id]);
        }
        if (byId.has(row.id)) byId.set(row.id, entry);
        else newEntries.unshift(entry);
        results.push({ id: row.id, ok: true, published: true });
      } catch (error) {
        console.error(`Publishing failed for track ${row.id}`, error);
        results.push({ id: row.id, ok: false, reason: "Publiceringen misslyckades." });
      }
    }

    for (const failed of failedIds) {
      await lockClient.query(
        "UPDATE energy_hour.track SET status='failed', failure_reason=$1, updated_at=now() WHERE id=$2",
        [failed.reason, failed.id]
      );
      await lockClient.query(
        "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'publish-track-failed',$2)",
        [randomUUID(), failed.id]
      );
    }

    const publishedIds = results.filter((result) => result.ok).map((result) => result.id);
    if (publishedIds.length) {
      await writePlaylist(artist.artist_slug, [...newEntries, ...byId.values()],
        (key, body) => putPlaylist(s3, targetBucket, key, body));
      await lockClient.query(
        "UPDATE energy_hour.track SET status='published', published_at=coalesce(published_at, now()), updated_at=now() WHERE id = ANY($1)",
        [publishedIds]
      );
      for (const id of publishedIds) {
        await lockClient.query(
          "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'publish-track',$2)",
          [randomUUID(), id]
        );
      }
    }
    return results;
  } finally {
    await playlistLock(lockClient, artist, false).catch(() => {});
    lockClient.release();
  }
}

// Picks up every track left in 'uploaded' with a validated audio file, one
// batch per invocation. Scheduled on a cron (see deploy/infra/media-job.tf),
// so an interrupted run or a track skipped this time is retried next tick -
// the "Automatisk återhämtning" principle from docs/TRACK_UPLOAD_PLAN.md.
export async function run() {
  const pool = getPool();
  const s3 = getS3();
  const sourceBucket = required("MEDIA_JOB_SOURCE_BUCKET");
  const targetBucket = required("MEDIA_JOB_TARGET_BUCKET");
  try {
    await reconcileLegacyPlaylist(pool, s3, targetBucket);
    const tracks = await findCandidateTracks(pool);
    const results = [];
    for (const track of tracks) {
      results.push(await processTrack(pool, s3, sourceBucket, targetBucket, track));
    }
    // New uploads first; whatever is left of the batch goes to backfill.
    for (const track of await findBackfillTracks(pool, BATCH_SIZE - tracks.length)) {
      results.push(await backfillTrack(pool, s3, targetBucket, track));
    }
    for (const [trackId, images] of Map.groupBy(await findWaitingImages(pool), (image) => image.track_id)) {
      results.push(...await processTrackImages(pool, s3, sourceBucket, targetBucket, trackId, images));
    }
    results.push(...await publishReadyTracks(pool, s3, targetBucket));
    return results;
  } finally {
    await buildSignal.send();
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run()
    .then((results) => {
      console.log(JSON.stringify(results));
      process.exit(results.some((r) => r.ok === false) ? 1 : 0);
    })
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}
