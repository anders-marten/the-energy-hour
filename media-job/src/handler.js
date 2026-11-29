import pg from "pg";
import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { S3Client, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { planAudioAction, buildMediaObjectKey, durationsMatch, isMoovFirst, buildPlaylistEntry, buildEnergyCurve, encodeEnergyCurve, pickCoverColor, ProcessingError } from "./service.js";
import { renderAudio, probeDurationSeconds, decodeMonoPcm, ENERGY_SAMPLE_RATE } from "./ffmpeg.js";
import { renderImage, coverColor } from "./images.js";
import { generateFallbackCover } from "./fallback-cover.js";
import { validatePlaylistEntry } from "./playlist-validation.js";

const BATCH_SIZE = Number(process.env.MEDIA_JOB_BATCH_SIZE || 5);
const MEDIA_PUBLIC_BASE = process.env.MEDIA_JOB_PUBLIC_BASE_URL || "https://media.the-energy-hour.com";
const PLAYLIST_KEY = "playlist.json";
// playlist.json now has two independent writers - this and admin's
// "Publicera"/edit flow (admin/src/handler.js's publishTrackEntry), which
// writes an initial "bearbetning pågår" stub the moment a track is
// submitted, before this job ever processes it. Must be the exact same
// constant in both places so they serialize against each other instead of
// racing on the same object. Picked far outside hashtext()'s 32-bit range
// so it can never collide with this file's own per-track advisory locks
// (pg_advisory_lock(hashtext(track_id)), used in processTrack).
const PLAYLIST_LOCK_KEY = 1000000000000;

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
    `SELECT id, title, duration_seconds, cover_object_key, thumbnail_object_key FROM energy_hour.track
     WHERE status = 'uploaded'
       -- Gate on the admin's explicit "Publicera" (see admin/src/handler.js's
       -- submitTrack), not just a validated upload: without this, every
       -- validated audio upload would be processed and published the
       -- moment this job next runs, even mid-edit.
       AND submitted_at IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM energy_hour.track_upload u
         WHERE u.track_id = energy_hour.track.id AND u.kind = 'audio' AND u.state = 'validated'
       )
     ORDER BY created_at ASC
     LIMIT $1`,
    [BATCH_SIZE]
  );
  return rows;
}

async function loadValidatedUploads(client, trackId) {
  const { rows } = await client.query(
    `SELECT kind, object_key, content_type FROM energy_hour.track_upload
     WHERE track_id = $1 AND state = 'validated'`,
    [trackId]
  );
  return Object.fromEntries(rows.map((row) => [row.kind, row]));
}

async function processAudio(s3, sourceBucket, targetBucket, trackId, upload, title, expectedDuration, tempDir) {
  const plan = planAudioAction(upload.content_type);
  const sourcePath = path.join(tempDir, "source");
  const targetPath = path.join(tempDir, `target.${plan.format}`);
  await writeFile(sourcePath, await downloadObject(s3, sourceBucket, upload.object_key));
  await renderAudio(sourcePath, targetPath, { ...plan, title });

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
  return { key, path: targetPath };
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

async function processImage(s3, sourceBucket, targetBucket, trackId, upload, kind) {
  const source = await downloadObject(s3, sourceBucket, upload.object_key);
  const rendered = await renderImage(source, kind);
  const key = buildMediaObjectKey(`${trackId}-${kind}`, rendered.buffer, "jpg");
  await publishIfMissing(s3, targetBucket, key, rendered.buffer, rendered.contentType);
  return { key, buffer: rendered.buffer };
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

async function processTrack(pool, s3, sourceBucket, targetBucket, track) {
  const lockClient = await pool.connect();
  const { rows: [{ locked }] } = await lockClient.query("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [track.id]);
  if (!locked) {
    lockClient.release();
    return { id: track.id, skipped: true };
  }

  let tempDir;
  try {
    const uploads = await loadValidatedUploads(lockClient, track.id);
    if (!uploads.audio) throw new ProcessingError("No validated audio upload found.");

    tempDir = await mkdtemp(path.join(tmpdir(), "media-job-"));
    const audio = await processAudio(s3, sourceBucket, targetBucket, track.id, uploads.audio, track.title, Number(track.duration_seconds), tempDir);
    const energyKey = await publishEnergy(s3, targetBucket, track.id, audio.path);

    let cover = null;
    if (uploads.cover) {
      cover = await processImage(s3, sourceBucket, targetBucket, track.id, uploads.cover, "cover");
    } else if (!track.cover_object_key) {
      cover = await processFallbackImage(s3, targetBucket, track.id, track.title, "cover");
    }

    let thumbnail = null;
    if (uploads.cover) {
      // Derived from the same uploaded cover image, just resized to the
      // thumbnail's own target width - not a separate upload (see
      // docs/TRACK_UPLOAD_PLAN.md, "Uploadflödet").
      thumbnail = await processImage(s3, sourceBucket, targetBucket, track.id, uploads.cover, "thumbnail");
    } else if (!track.thumbnail_object_key) {
      thumbnail = await processFallbackImage(s3, targetBucket, track.id, track.title, "thumbnail");
    }

    const color = await coverColor(cover ? cover.buffer : await downloadObject(s3, targetBucket, track.cover_object_key));

    await lockClient.query("BEGIN");
    await lockClient.query(
      `UPDATE energy_hour.track SET
         audio_object_key = $1,
         cover_object_key = coalesce($2, cover_object_key),
         thumbnail_object_key = coalesce($3, thumbnail_object_key),
         energy_object_key = $5,
         cover_color = $6,
         status = 'ready',
         updated_at = now()
       WHERE id = $4`,
      [audio.key, cover?.key ?? null, thumbnail?.key ?? null, track.id, energyKey, color]
    );
    await lockClient.query(
      "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'process-track',$2)",
      [randomUUID(), track.id]
    );
    await lockClient.query("COMMIT");
    return { id: track.id, ok: true };
  } catch (error) {
    await lockClient.query("ROLLBACK").catch(() => {});
    const reason = error instanceof ProcessingError ? error.message : "Bearbetningen misslyckades.";
    if (!(error instanceof ProcessingError)) console.error(`Processing failed for track ${track.id}`, error);
    await lockClient.query(
      "UPDATE energy_hour.track SET status='failed', failure_reason=$1, updated_at=now() WHERE id=$2",
      [reason, track.id]
    );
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

// Tracks published before the energy curve and cover colour existed (or whose
// derivation failed) get them here, from their already published audio and
// cover, without re-encoding anything. The row goes back to 'ready' so
// publishReadyTracks rewrites its playlist entry in the same run; its
// published_at is kept. A track that fails is skipped for a day (see the
// 'derive-failed' audit row) instead of retried on every tick, and is never
// marked 'failed', since it is live and playable without this data.
async function findBackfillTracks(pool, limit) {
  if (limit <= 0) return [];
  const { rows } = await pool.query(
    `SELECT id, title, audio_object_key, cover_object_key, thumbnail_object_key FROM energy_hour.track t
     WHERE status = 'published'
       AND audio_object_key IS NOT NULL
       AND (cover_color IS NULL OR energy_object_key IS NULL)
       AND NOT EXISTS (
         SELECT 1 FROM energy_hour.admin_audit a
         WHERE a.track_id = t.id AND a.action = 'derive-failed' AND a.created_at > now() - interval '1 day'
       )
     ORDER BY created_at ASC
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
    tempDir = await mkdtemp(path.join(tmpdir(), "media-job-"));
    const audioPath = path.join(tempDir, path.basename(track.audio_object_key));
    await writeFile(audioPath, await downloadObject(s3, targetBucket, track.audio_object_key));
    const energyKey = await publishEnergy(s3, targetBucket, track.id, audioPath);
    const imageKey = track.cover_object_key || track.thumbnail_object_key;
    const color = imageKey ? await coverColor(await downloadObject(s3, targetBucket, imageKey)) : pickCoverColor([]);
    await lockClient.query(
      `UPDATE energy_hour.track SET energy_object_key=$1, cover_color=$2, status='ready', updated_at=now()
       WHERE id=$3 AND status='published'`,
      [energyKey, color, track.id]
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

async function fetchCurrentPlaylist(s3, bucket) {
  try {
    const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: PLAYLIST_KEY }));
    const bytes = await object.Body.transformToByteArray();
    const tracks = JSON.parse(Buffer.from(bytes).toString("utf8"));
    return Array.isArray(tracks) ? tracks : [];
  } catch (error) {
    if (error.name === "NoSuchKey" || error.Code === "NoSuchKey") return [];
    throw error;
  }
}

async function loadReadyTrackRows(pool) {
  const { rows } = await pool.query(`
    SELECT t.*,
      coalesce((SELECT json_object_agg(platform,url) FROM energy_hour.track_link l WHERE l.track_id=t.id),'{}'::json) AS links,
      r.release_type, r.release_date, r.label, r.isrc, r.barcode
    FROM energy_hour.track t
    LEFT JOIN energy_hour.track_release r ON r.track_id = t.id
    WHERE t.status = 'ready'
    ORDER BY t.created_at ASC
    LIMIT $1`, [BATCH_SIZE]);
  return rows;
}

// Publishing is "efter uppladdning ... automatiskt" (per the plan): no
// separate site rebuild - the live site fetches playlist.json and lyrics
// straight from the media bucket at runtime (see src/app.js), so writing
// the updated file here *is* the publish step. Batches every ready track
// into a single read-modify-write of playlist.json, held under
// PLAYLIST_LOCK_KEY so it can't race admin's own writes to the same object
// (see docs/TRACK_UPLOAD_PLAN.md, "Publicering").
async function publishReadyTracks(pool, s3, targetBucket) {
  const rows = await loadReadyTrackRows(pool);
  if (!rows.length) return [];

  const lockClient = await pool.connect();
  await lockClient.query("SELECT pg_advisory_lock($1)", [PLAYLIST_LOCK_KEY]);
  try {
    const tracks = await fetchCurrentPlaylist(s3, targetBucket);
    const byId = new Map(tracks.map((entry) => [entry.id, entry]));
    const results = [];
    const failedIds = [];

    for (const row of rows) {
      const entry = buildPlaylistEntry(row, MEDIA_PUBLIC_BASE);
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
      try {
        if (row.lyrics) {
          await s3.send(new PutObjectCommand({
            Bucket: targetBucket,
            Key: `lyrics/${row.slug}.txt`,
            Body: row.lyrics,
            ContentType: "text/plain; charset=utf-8",
            CacheControl: "no-cache"
          }));
        }
        byId.set(row.id, entry);
        results.push({ id: row.id, ok: true, published: true });
      } catch (error) {
        console.error(`Publishing failed for track ${row.id}`, error);
        results.push({ id: row.id, ok: false, reason: "Publiceringen misslyckades." });
      }
    }

    for (const failed of failedIds) {
      await pool.query(
        "UPDATE energy_hour.track SET status='failed', failure_reason=$1, updated_at=now() WHERE id=$2",
        [failed.reason, failed.id]
      );
      await pool.query(
        "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'publish-track-failed',$2)",
        [randomUUID(), failed.id]
      );
    }

    const publishedIds = results.filter((result) => result.ok).map((result) => result.id);
    if (publishedIds.length) {
      await s3.send(new PutObjectCommand({
        Bucket: targetBucket,
        Key: PLAYLIST_KEY,
        Body: JSON.stringify([...byId.values()], null, 2) + "\n",
        ContentType: "application/json; charset=utf-8",
        CacheControl: "no-cache"
      }));
      await pool.query(
        "UPDATE energy_hour.track SET status='published', published_at=coalesce(published_at, now()), updated_at=now() WHERE id = ANY($1)",
        [publishedIds]
      );
      for (const id of publishedIds) {
        await pool.query(
          "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'publish-track',$2)",
          [randomUUID(), id]
        );
      }
    }
    return results;
  } finally {
    await lockClient.query("SELECT pg_advisory_unlock($1)", [PLAYLIST_LOCK_KEY]).catch(() => {});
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
    const tracks = await findCandidateTracks(pool);
    const results = [];
    for (const track of tracks) {
      results.push(await processTrack(pool, s3, sourceBucket, targetBucket, track));
    }
    // New uploads first; whatever is left of the batch goes to backfill.
    for (const track of await findBackfillTracks(pool, BATCH_SIZE - tracks.length)) {
      results.push(await backfillTrack(pool, s3, targetBucket, track));
    }
    results.push(...await publishReadyTracks(pool, s3, targetBucket));
    return results;
  } finally {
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
