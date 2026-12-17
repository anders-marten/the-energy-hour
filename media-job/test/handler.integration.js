// Exercises the real run() pipeline end to end against the local Docker
// stack (see admin/compose.local.yaml and admin/scripts/migrate-local.sh -
// this test reuses the same instance, plus a one-time manually created
// energy_hour_media_job_app role, see admin/migrations/003_track_processing.sql).
// Like admin/test/storage.integration.js, this assumes that stack is
// already running; it is not part of `npm test`, only
// `npm run test:integration`. CI starts the stack itself (see the
// media-job-test job in .github/workflows/deploy.yml).
import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { execFileSync } from "node:child_process";
import { S3Client, CreateBucketCommand, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { randomUUID } from "node:crypto";
import { makePngBuffer } from "./fixtures.js";

const OWNER_URL = process.env.MEDIA_JOB_TEST_OWNER_URL || "postgresql://energy_hour_app:apppw@127.0.0.1:5434/energy_hour";
const SOURCE_BUCKET = "the-energy-hour-admin-test-job";
const TARGET_BUCKET = "the-energy-hour-media-test-job";

function s3Client() {
  return new S3Client({
    region: "us-east-1",
    endpoint: "http://127.0.0.1:8791",
    forcePathStyle: true,
    credentials: { accessKeyId: "local-storage", secretAccessKey: "local-storage-only" }
  });
}

function makeWavFile() {
  // Real audio, not a synthetic fixture buffer: processAudio runs it
  // through the real ffmpeg (see ffmpeg.js), which a hand-built WAV header
  // alone would not exercise meaningfully.
  const path = `/tmp/media-job-it-${randomUUID()}.wav`;
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", path]);
  return path;
}

function setJobEnv() {
  process.env.MEDIA_JOB_DATABASE_URL = "postgresql://energy_hour_media_job_app:mediajobpw@127.0.0.1:5434/energy_hour";
  process.env.MEDIA_JOB_DATABASE_SSL = "off";
  process.env.MEDIA_JOB_S3_REGION = "us-east-1";
  process.env.MEDIA_JOB_S3_ENDPOINT = "http://127.0.0.1:8791";
  process.env.MEDIA_JOB_S3_ACCESS_KEY = "local-storage";
  process.env.MEDIA_JOB_S3_SECRET_KEY = "local-storage-only";
  process.env.MEDIA_JOB_SOURCE_BUCKET = SOURCE_BUCKET;
  process.env.MEDIA_JOB_TARGET_BUCKET = TARGET_BUCKET;
  process.env.MEDIA_JOB_PUBLIC_BASE_URL = "https://media.the-energy-hour.com";
}

async function seedTrack(owner, s3, { submitted }) {
  const id = randomUUID();
  await owner.query(
    "INSERT INTO energy_hour.track(id,title,slug,status,submitted_at) VALUES($1,$2,$3,'uploaded',$4)",
    [id, `Integration ${id}`, `integration-${id}`, submitted ? new Date() : null]
  );

  const { readFileSync } = await import("node:fs");
  const audioPath = makeWavFile();
  const audioKey = `uploads/${id}/audio.wav`;
  await s3.send(new PutObjectCommand({ Bucket: SOURCE_BUCKET, Key: audioKey, Body: readFileSync(audioPath), ContentType: "audio/wav" }));
  await owner.query(
    "INSERT INTO energy_hour.track_upload(id,track_id,kind,object_key,content_type,state) VALUES($1,$2,'audio',$3,'audio/wav','validated')",
    [randomUUID(), id, audioKey]
  );
  await owner.query("UPDATE energy_hour.track SET duration_seconds=1, audio_object_key=$1 WHERE id=$2", [audioKey, id]);

  const coverKey = `uploads/${id}/cover.png`;
  await s3.send(new PutObjectCommand({ Bucket: SOURCE_BUCKET, Key: coverKey, Body: makePngBuffer(600, 600), ContentType: "image/png" }));
  await owner.query(
    "INSERT INTO energy_hour.track_upload(id,track_id,kind,object_key,content_type,state) VALUES($1,$2,'cover',$3,'image/png','validated')",
    [randomUUID(), id, coverKey]
  );

  return id;
}

test("run() only processes submitted tracks, and derives the thumbnail from the uploaded cover", async () => {
  const owner = new pg.Pool({ connectionString: OWNER_URL, ssl: false });
  const s3 = s3Client();
  await s3.send(new CreateBucketCommand({ Bucket: SOURCE_BUCKET })).catch(() => {});
  await s3.send(new CreateBucketCommand({ Bucket: TARGET_BUCKET })).catch(() => {});

  let submittedId, notSubmittedId;
  try {
    submittedId = await seedTrack(owner, s3, { submitted: true });
    notSubmittedId = await seedTrack(owner, s3, { submitted: false });

    setJobEnv();

    const { run } = await import("../src/handler.js");
    await run();

    const { rows } = await owner.query(
      "SELECT id,status,thumbnail_object_key,cover_object_key,energy_object_key,cover_color FROM energy_hour.track WHERE id = ANY($1)",
      [[submittedId, notSubmittedId]]
    );
    const submitted = rows.find((row) => row.id === submittedId);
    const notSubmitted = rows.find((row) => row.id === notSubmittedId);

    assert.equal(notSubmitted.status, "uploaded", "a track without submitted_at must not be touched by run()");
    assert.equal(notSubmitted.thumbnail_object_key, null);

    assert.ok(["ready", "published"].includes(submitted.status), `expected submitted track to be processed, got ${submitted.status}`);
    // No separate 'thumbnail' upload exists for this track at all - the
    // only possible source for this key is the uploaded cover.
    assert.ok(submitted.thumbnail_object_key, "thumbnail must be derived from the uploaded cover");
    assert.ok(submitted.cover_object_key);
    assert.notEqual(submitted.thumbnail_object_key, submitted.cover_object_key);
    // Derived presentation data for the player (see buildEnergyCurve and
    // pickCoverColor in src/service.js).
    assert.match(submitted.energy_object_key, /-energy-[0-9a-f]{8}\.json$/);
    assert.match(submitted.cover_color, /^#[0-9a-f]{6}$/);
    assert.equal(notSubmitted.energy_object_key, null);
  } finally {
    for (const id of [submittedId, notSubmittedId].filter(Boolean)) {
      await owner.query("DELETE FROM energy_hour.track WHERE id=$1", [id]);
    }
    await owner.end();
  }
});

for (const existingEnergy of [false, true]) {
  const name = existingEnergy
    ? "run() keeps the published energy URL when backfilling only cover colour in root mode"
    : "run() backfills energy and colour for an already published track, keeping published_at";
  test(name, async () => {
    const owner = new pg.Pool({ connectionString: OWNER_URL, ssl: false });
    const s3 = s3Client();
    await s3.send(new CreateBucketCommand({ Bucket: SOURCE_BUCKET })).catch(() => {});
    await s3.send(new CreateBucketCommand({ Bucket: TARGET_BUCKET })).catch(() => {});
    const { readFileSync } = await import("node:fs");

    const id = randomUUID();
    const audioKey = `${id}-aaaa1111.m4a`;
    const coverKey = `${id}-cover-bbbb2222.jpg`;
    await s3.send(new PutObjectCommand({ Bucket: TARGET_BUCKET, Key: audioKey, Body: readFileSync(makeWavFile()), ContentType: "audio/mp4" }));
    await s3.send(new PutObjectCommand({ Bucket: TARGET_BUCKET, Key: coverKey, Body: makePngBuffer(600, 600), ContentType: "image/jpeg" }));
    const energyKey = existingEnergy ? `${id}-energy-01234567.json` : null;
    const energyUrl = `https://media.the-energy-hour.com/${energyKey}`;
    if (existingEnergy) {
      await s3.send(new PutObjectCommand({ Bucket: TARGET_BUCKET, Key: energyKey, Body: "{}" }));
      const object = await s3.send(new GetObjectCommand({ Bucket: TARGET_BUCKET, Key: "playlist.json" }))
        .catch((error) => {
          if (error.name !== "NoSuchKey") throw error;
          return null;
        });
      const existing = object ? JSON.parse(await object.Body.transformToString()) : [];
      await s3.send(new PutObjectCommand({
        Bucket: TARGET_BUCKET, Key: "playlist.json", Body: JSON.stringify([...existing, { id, energy: energyUrl }])
      }));
    }
    const publishedAt = new Date("2026-01-02T03:04:05Z");
    await owner.query(
      `INSERT INTO energy_hour.track(id,title,slug,status,submitted_at,published_at,audio_object_key,cover_object_key,duration_seconds,energy_object_key)
       VALUES($1,$2,$3,'published',now(),$4,$5,$6,1,$7)`,
      [id, `Backfill ${id}`, `backfill-${id}`, publishedAt, audioKey, coverKey, energyKey]
    );

    try {
      setJobEnv();
      process.env.TEH_PLAYLIST_MODE = "root";
      const { run } = await import("../src/handler.js");
      // Earlier tests or local data may hold other backfill candidates, so run
      // until this track has been handled (each run takes one batch).
      let row;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        await run();
        ({ rows: [row] } = await owner.query("SELECT status,published_at,cover_color,energy_object_key FROM energy_hour.track WHERE id=$1", [id]));
        if (row.status === "published" && row.cover_color && row.energy_object_key) break;
      }
      assert.equal(row.status, "published");
      assert.equal(row.published_at.toISOString(), publishedAt.toISOString());
      assert.match(row.cover_color, /^#[0-9a-f]{6}$/);
      assert.match(row.energy_object_key, /-energy-[0-9a-f]{8}\.json$/);

      const playlist = JSON.parse(Buffer.from(await (await s3.send(new GetObjectCommand({ Bucket: TARGET_BUCKET, Key: "playlist.json" }))).Body.transformToByteArray()).toString("utf8"));
      const entry = playlist.find((item) => item.id === id);
      assert.equal(entry.color, row.cover_color);
      assert.ok(entry.energy.endsWith(row.energy_object_key));
      if (existingEnergy) {
        assert.equal(row.energy_object_key, energyKey);
        assert.equal(entry.energy, energyUrl);
      }
    } finally {
      await owner.query("DELETE FROM energy_hour.track WHERE id=$1", [id]);
      await owner.end();
    }
  });
}

test("run() swaps a published track's cover, then its audio, keeping what was not replaced", async () => {
  const owner = new pg.Pool({ connectionString: OWNER_URL, ssl: false });
  const s3 = s3Client();
  await s3.send(new CreateBucketCommand({ Bucket: SOURCE_BUCKET })).catch(() => {});
  await s3.send(new CreateBucketCommand({ Bucket: TARGET_BUCKET })).catch(() => {});
  const { readFileSync } = await import("node:fs");

  const id = randomUUID();
  const audioKey = `${id}-aaaa1111.m4a`;
  const coverKey = `${id}-cover-bbbb2222.jpg`;
  const energyKey = `${id}-energy-cccc3333.json`;
  await s3.send(new PutObjectCommand({ Bucket: TARGET_BUCKET, Key: audioKey, Body: readFileSync(makeWavFile()), ContentType: "audio/mp4" }));
  await s3.send(new PutObjectCommand({ Bucket: TARGET_BUCKET, Key: coverKey, Body: makePngBuffer(600, 600), ContentType: "image/jpeg" }));
  await s3.send(new PutObjectCommand({ Bucket: TARGET_BUCKET, Key: energyKey, Body: "{}" }));
  const publishedAt = new Date("2026-01-02T03:04:05Z");
  // Live, as media-job left it: status published, the queue set again by a
  // new upload (validateUpload sets 'uploaded').
  await owner.query(
    `INSERT INTO energy_hour.track(id,title,slug,status,submitted_at,published_at,audio_object_key,cover_object_key,
       thumbnail_object_key,duration_seconds,energy_object_key,cover_color)
     VALUES($1,$2,$3,'uploaded',now(),$4,$5,$6,$6,1,$7,'#123456')`,
    [id, `Replace ${id}`, `replace-${id}`, publishedAt, audioKey, coverKey, energyKey]
  );
  async function addUpload(kind, key, body, contentType) {
    await s3.send(new PutObjectCommand({ Bucket: SOURCE_BUCKET, Key: key, Body: body, ContentType: contentType }));
    const uploadId = randomUUID();
    await owner.query(
      "INSERT INTO energy_hour.track_upload(id,track_id,kind,object_key,content_type,state) VALUES($1,$2,$3,$4,$5,'validated')",
      [uploadId, id, kind, key, contentType]
    );
    return uploadId;
  }
  async function runUntilPublished(uploadId) {
    const { run } = await import("../src/handler.js");
    let row;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await run();
      ({ rows: [row] } = await owner.query(
        `SELECT t.*, (SELECT state FROM energy_hour.track_upload WHERE id=$2) AS upload_state
         FROM energy_hour.track t WHERE t.id=$1`, [id, uploadId]));
      if (row.status === "published" && row.upload_state === "processed") break;
    }
    return row;
  }

  try {
    setJobEnv();
    process.env.TEH_PLAYLIST_MODE = "root";

    const coverUpload = await addUpload("cover", `uploads/${id}/cover.png`, makePngBuffer(700, 700), "image/png");
    const covered = await runUntilPublished(coverUpload);
    assert.equal(covered.status, "published");
    assert.equal(covered.upload_state, "processed");
    assert.equal(covered.audio_object_key, audioKey, "a new cover keeps the published audio");
    assert.equal(covered.energy_object_key, energyKey, "and its energy curve");
    assert.notEqual(covered.cover_object_key, coverKey);
    assert.notEqual(covered.thumbnail_object_key, coverKey);
    assert.equal(covered.published_at.toISOString(), publishedAt.toISOString());

    await owner.query("UPDATE energy_hour.track SET status='uploaded' WHERE id=$1", [id]);
    const audioUpload = await addUpload("audio", `uploads/${id}/audio.wav`, readFileSync(makeWavFile()), "audio/wav");
    const replaced = await runUntilPublished(audioUpload);
    assert.equal(replaced.status, "published");
    assert.equal(replaced.upload_state, "processed");
    assert.notEqual(replaced.audio_object_key, audioKey);
    assert.match(replaced.energy_object_key, /-energy-[0-9a-f]{8}\.json$/);
    assert.notEqual(replaced.energy_object_key, energyKey);
    assert.equal(replaced.cover_object_key, covered.cover_object_key, "a new audio file keeps the new cover");
    // The loudness report is kept on the audio upload (see loudness.js).
    const { rows: [{ audio_processing: report }] } = await owner.query(
      "SELECT audio_processing FROM energy_hour.track_upload WHERE id=$1", [audioUpload]);
    assert.equal(report.limitedBy, "loudness");
    assert.ok(report.gainDb > 0, `a -18 dBFS sine is raised, got ${report.gainDb} dB`);
    assert.ok(Math.abs(report.output.integratedLufs - report.targetLufs) <= 0.5);
    assert.ok(report.output.truePeakDbtp <= report.ceilingDbtp + 0.05);
    assert.ok(report.timingsMs.download >= 0 && report.timingsMs.total >= report.timingsMs.measure);

    const playlist = JSON.parse(Buffer.from(await (await s3.send(new GetObjectCommand({ Bucket: TARGET_BUCKET, Key: "playlist.json" }))).Body.transformToByteArray()).toString("utf8"));
    const entry = playlist.find((item) => item.id === id);
    assert.ok(entry.audio.endsWith(replaced.audio_object_key));
    assert.ok(entry.cover.endsWith(replaced.cover_object_key));
  } finally {
    await owner.query("DELETE FROM energy_hour.track WHERE id=$1", [id]);
    await owner.end();
  }
});

test("run() renders a published track's own pictures and publishes them, a broken one only failing itself", async () => {
  const owner = new pg.Pool({ connectionString: OWNER_URL, ssl: false });
  const s3 = s3Client();
  await s3.send(new CreateBucketCommand({ Bucket: SOURCE_BUCKET })).catch(() => {});
  await s3.send(new CreateBucketCommand({ Bucket: TARGET_BUCKET })).catch(() => {});
  const id = randomUUID();
  const draft = randomUUID();
  const coverKey = `${id}-cover-bbbb2222.jpg`;
  await owner.query(
    `INSERT INTO energy_hour.track(id,title,slug,status,submitted_at,published_at,audio_object_key,cover_object_key,duration_seconds,
       energy_object_key,cover_color,cover_variants)
     VALUES($1,$2,$3,'published',now(),now(),$4,$5,1,$6,'#123456','[]')`,
    [id, `Pictures ${id}`, `pictures-${id}`, `${id}-aaaa1111.m4a`, coverKey, `${id}-energy-cccc3333.json`]
  );
  await owner.query("INSERT INTO energy_hour.track(id,title,slug,status) VALUES($1,$2,$3,'draft')", [draft, `Draft ${draft}`, `draft-${draft}`]);
  const addImage = async (track, position, body) => {
    const imageId = randomUUID();
    const key = `uploads/${track}/${imageId}.png`;
    await s3.send(new PutObjectCommand({ Bucket: SOURCE_BUCKET, Key: key, Body: body, ContentType: "image/png" }));
    await owner.query(
      "INSERT INTO energy_hour.track_image(id,track_id,position,focus_x,upload_key,state) VALUES($1,$2,$3,$4,$5,'validated')",
      [imageId, track, position, position * 10, key]
    );
    return imageId;
  };
  try {
    setJobEnv();
    process.env.TEH_PLAYLIST_MODE = "root";
    const second = await addImage(id, 2, makePngBuffer(900, 600));
    const first = await addImage(id, 1, makePngBuffer(1500, 1000));
    const broken = await addImage(id, 3, Buffer.from("not a picture"));
    const waiting = await addImage(draft, 1, makePngBuffer(900, 600));
    const { run } = await import("../src/handler.js");
    const states = async () => Object.fromEntries((await owner.query(
      "SELECT id, state FROM energy_hour.track_image WHERE id=ANY($1)", [[first, second, broken, waiting]])).rows.map((row) => [row.id, row.state]));
    for (let attempt = 0; attempt < 20 && (await states())[broken] === "validated"; attempt += 1) await run();
    assert.deepEqual(await states(), { [first]: "ready", [second]: "ready", [broken]: "failed", [waiting]: "validated" });
    const { rows: [track] } = await owner.query("SELECT status FROM energy_hour.track WHERE id=$1", [id]);
    assert.equal(track.status, "published");

    const playlist = JSON.parse(await (await s3.send(new GetObjectCommand({ Bucket: TARGET_BUCKET, Key: "playlist.json" }))).Body.transformToString());
    const { images } = playlist.find((item) => item.id === id);
    assert.deepEqual(images.map(({ x, set }) => [x, set.map(({ width, height }) => [width, height])]),
      [[10, [[1280, 853], [1500, 1000]]], [20, [[900, 600]]]]);
    const { pathname } = new URL(images[0].set[0].url);
    const file = await s3.send(new GetObjectCommand({ Bucket: TARGET_BUCKET, Key: pathname.slice(1) }));
    assert.equal(file.ContentType, "image/webp");
  } finally {
    await owner.query("DELETE FROM energy_hour.track WHERE id=ANY($1)", [[id, draft]]);
    await owner.end();
  }
});
