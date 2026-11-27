import pg from "pg";
import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { S3Client, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { planAudioAction, buildMediaObjectKey, durationsMatch, isMoovFirst, buildPlaylistEntry, ProcessingError } from "./service.js";
import { renderAudio, probeDurationSeconds } from "./ffmpeg.js";
import { renderImage } from "./images.js";
import { generateFallbackCover } from "./fallback-cover.js";
import { validatePlaylistEntry } from "./playlist-validation.js";

const BATCH_SIZE = Number(process.env.MEDIA_JOB_BATCH_SIZE || 5);
const MEDIA_PUBLIC_BASE = process.env.MEDIA_JOB_PUBLIC_BASE_URL || "https://media.the-energy-hour.com";
const PLAYLIST_KEY = "playlist.json";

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
  return key;
}

async function processImage(s3, sourceBucket, targetBucket, trackId, upload, kind) {
  const source = await downloadObject(s3, sourceBucket, upload.object_key);
  const rendered = await renderImage(source, kind);
  const key = buildMediaObjectKey(`${trackId}-${kind}`, rendered.buffer, "jpg");
  await publishIfMissing(s3, targetBucket, key, rendered.buffer, rendered.contentType);
  return key;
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
  return key;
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
    const audioKey = await processAudio(s3, sourceBucket, targetBucket, track.id, uploads.audio, track.title, Number(track.duration_seconds), tempDir);

    let coverKey = null;
    if (uploads.cover) {
      coverKey = await processImage(s3, sourceBucket, targetBucket, track.id, uploads.cover, "cover");
    } else if (!track.cover_object_key) {
      coverKey = await processFallbackImage(s3, targetBucket, track.id, track.title, "cover");
    }

    let thumbnailKey = null;
    if (uploads.thumbnail) {
      thumbnailKey = await processImage(s3, sourceBucket, targetBucket, track.id, uploads.thumbnail, "thumbnail");
    } else if (!track.thumbnail_object_key) {
      thumbnailKey = await processFallbackImage(s3, targetBucket, track.id, track.title, "thumbnail");
    }

    await lockClient.query("BEGIN");
    await lockClient.query(
      `UPDATE energy_hour.track SET
         audio_object_key = $1,
         cover_object_key = coalesce($2, cover_object_key),
         thumbnail_object_key = coalesce($3, thumbnail_object_key),
         status = 'ready',
         updated_at = now()
       WHERE id = $4`,
      [audioKey, coverKey, thumbnailKey, track.id]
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
// into a single read-modify-write of playlist.json to minimize the window
// for a lost update if something else writes concurrently (there is no
// locking around the object itself yet - see docs/TRACK_UPLOAD_PLAN.md and
// the README roadmap for multi-writer concurrency).
async function publishReadyTracks(pool, s3, targetBucket) {
  const rows = await loadReadyTrackRows(pool);
  if (!rows.length) return [];

  const tracks = await fetchCurrentPlaylist(s3, targetBucket);
  const byId = new Map(tracks.map((entry) => [entry.id, entry]));
  const results = [];
  const failedIds = [];

  for (const row of rows) {
    const entry = buildPlaylistEntry(row, MEDIA_PUBLIC_BASE);
    const validationErrors = validatePlaylistEntry(entry);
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
      "UPDATE energy_hour.track SET status='published', published_at=now(), updated_at=now() WHERE id = ANY($1)",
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
