import pg from "pg";
import { randomUUID, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { S3Client, PutObjectCommand, HeadObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  MAX_BODY_BYTES, constantTimeEqual, createSession, verifySession, validateTrack, randomChallengeCode, challengeHash,
  ValidationError, sha256Hex, assertUploadSize, validateAudioBuffer, validateImageBuffer, assertValidUtf8Text
} from "./service.js";

const adminHtml = readFileSync(new URL("../public/admin.html", import.meta.url), "utf8");

function required(name) {
  if (!process.env[name]) throw new Error(`${name} is not set.`);
  return process.env[name];
}

function decodeBody(event) {
  const body = event.body || "";
  return event.isBase64Encoded ? Buffer.from(body, "base64") : Buffer.from(body);
}

function json(statusCode, body, extra = {}) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
    body: body === undefined ? "" : JSON.stringify(body)
  };
}

let pool;
function getPool() {
  if (!pool) {
    pool = new pg.Pool({
      connectionString: required("ADMIN_DATABASE_URL"),
      ssl: process.env.ADMIN_DATABASE_SSL === "off" ? false : {
        rejectUnauthorized: true,
        ...(process.env.ADMIN_DATABASE_CA ? { ca: process.env.ADMIN_DATABASE_CA.replace(/\\n/g, "\n") } : {})
      },
      max: 2,
      statement_timeout: 5000,
      connectionTimeoutMillis: 5000
    });
  }
  return pool;
}

let s3;
function getS3() {
  if (!s3) {
    s3 = new S3Client({
      region: required("ADMIN_S3_REGION"),
      endpoint: required("ADMIN_S3_ENDPOINT"),
      forcePathStyle: true,
      credentials: {
        accessKeyId: required("ADMIN_S3_ACCESS_KEY"),
        secretAccessKey: required("ADMIN_S3_SECRET_KEY")
      },
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED"
    });
  }
  return s3;
}

function cookieToken(event) {
  const raw = String(event.headers?.cookie || event.headers?.Cookie || "");
  const match = raw.match(/(?:^|;\s*)the_energy_hour_admin=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

function auth(event) {
  return verifySession(required("ADMIN_SESSION_SECRET"), cookieToken(event));
}

async function sendEmail(email, code) {
  // Locally, serve-local.js never sets this secret (only production has it,
  // via Terraform), so the sign-in code is just logged for the operator to
  // read instead of actually being emailed.
  if (!process.env.ADMIN_TEM_SECRET_KEY) {
    console.log(`[local dev] sign-in code for ${email}: ${code}`);
    return;
  }
  const projectId = required("ADMIN_TEM_PROJECT_ID");
  const secret = required("ADMIN_TEM_SECRET_KEY");
  const from = required("ADMIN_TEM_FROM");
  const region = process.env.ADMIN_TEM_REGION || "fr-par";
  const response = await fetch(`https://api.scaleway.com/transactional-email/v1alpha1/regions/${region}/emails`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Auth-Token": secret },
    body: JSON.stringify({
      project_id: projectId,
      from: { name: "The Energy Hour", email: from },
      to: [{ name: email, email }],
      subject: "The Energy Hour admin code",
      text: `Your sign-in code is ${code}. It expires in 10 minutes.`,
      html: `<p>Your sign-in code is <strong>${code}</strong>. It expires in 10 minutes.</p>`
    }),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`TEM returned ${response.status}`);
}

async function loginStart(event) {
  const bytes = decodeBody(event);
  if (bytes.length > MAX_BODY_BYTES) return json(413, { error: "Request too large." });
  let input;
  try { input = JSON.parse(bytes.toString("utf8")); } catch { return json(400, { error: "Invalid JSON." }); }

  const email = String(input.email || "").trim().toLowerCase();
  const passphrase = String(input.passphrase || "");
  const allowedEmail = String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  if (!allowedEmail || !constantTimeEqual(email, allowedEmail) || !constantTimeEqual(passphrase, required("ADMIN_PASSPHRASE"))) {
    return json(401, { error: "Sign-in denied." });
  }

  const code = randomChallengeCode();
  const id = randomUUID();
  await getPool().query(
    `INSERT INTO energy_hour.admin_login_challenge(id,email_hash,code_hash,expires_at)
     VALUES ($1,$2,$3,now()+interval '10 minutes')`,
    [id, createHashEmail(email), challengeHash(code)]
  );
  await sendEmail(email, code);
  return json(200, { challengeId: id });
}

function createHashEmail(email) {
  return createHash("sha256").update(email).digest("hex");
}

async function loginVerify(event) {
  const bytes = decodeBody(event);
  if (bytes.length > MAX_BODY_BYTES) return json(413, { error: "Request too large." });
  let input;
  try { input = JSON.parse(bytes.toString("utf8")); } catch { return json(400, { error: "Invalid JSON." }); }
  const id = String(input.challengeId || "");
  const code = String(input.code || "");
  if (!/^[0-9a-f-]{36}$/i.test(id) || !/^\d{6}$/.test(code)) return json(400, { error: "Invalid sign-in challenge." });

  const { rows } = await getPool().query(
    `SELECT email_hash, code_hash, expires_at, attempts, consumed_at
       FROM energy_hour.admin_login_challenge WHERE id=$1`,
    [id]
  );
  const challenge = rows[0];
  if (!challenge || challenge.consumed_at || new Date(challenge.expires_at).getTime() <= Date.now()) {
    return json(401, { error: "Sign-in challenge expired." });
  }
  if (challenge.attempts >= 5) return json(429, { error: "Too many attempts." });

  if (!constantTimeEqual(challenge.code_hash, challengeHash(code))) {
    await getPool().query("UPDATE energy_hour.admin_login_challenge SET attempts=attempts+1 WHERE id=$1", [id]);
    return json(401, { error: "Sign-in denied." });
  }

  await getPool().query("UPDATE energy_hour.admin_login_challenge SET consumed_at=now() WHERE id=$1", [id]);
  const session = createSession(required("ADMIN_SESSION_SECRET"), String(process.env.ADMIN_EMAIL || "").trim().toLowerCase());
  // Secure requires HTTPS; serve-local.js runs over plain HTTP, so browsers
  // would otherwise refuse to store the cookie there.
  const secure = process.env.ADMIN_LOCAL_DEV ? "" : " Secure;";
  return json(200, { ok: true }, {
    "Set-Cookie": `the_energy_hour_admin=${encodeURIComponent(session)};${secure} HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`
  });
}

async function listTracks() {
  const { rows } = await getPool().query(`
    SELECT t.*,
      coalesce((SELECT json_object_agg(platform,url) FROM energy_hour.track_link l WHERE l.track_id=t.id),'{}'::json) AS links,
      r.release_type,r.release_date,r.label,r.isrc,r.barcode
    FROM energy_hour.track t
    LEFT JOIN energy_hour.track_release r ON r.track_id=t.id
    ORDER BY t.created_at DESC`);
  return json(200, { tracks: rows });
}

async function createTrack(event) {
  const bytes = decodeBody(event);
  if (bytes.length > MAX_BODY_BYTES) return json(413, { error: "Request too large." });
  let input;
  try { input = JSON.parse(bytes.toString("utf8")); } catch { return json(400, { error: "Invalid JSON." }); }
  let track;
  try { track = validateTrack(input); } catch (error) { return json(400, { error: error.message }); }

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO energy_hour.track(id,title,slug,teaser,story,lyrics,credits,featured,status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'draft')`,
      [track.id, track.title, track.slug, track.teaser, track.story, track.lyrics, track.credits, track.featured]
    );
    await client.query(
      `INSERT INTO energy_hour.track_release(track_id,release_type,release_date,label,isrc,barcode)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT(track_id) DO UPDATE SET release_type=EXCLUDED.release_type,release_date=EXCLUDED.release_date,label=EXCLUDED.label,isrc=EXCLUDED.isrc,barcode=EXCLUDED.barcode`,
      [track.id, track.release.type || null, track.release.date || null, track.release.label || null, track.release.isrc || null, track.release.barcode || null]
    );
    for (const [platform, url] of Object.entries(input.links || {})) {
      if (!url) continue;
      try {
        const parsed = new URL(url);
        if (!["http:", "https:"].test(parsed.protocol)) continue;
      } catch { continue; }
      await client.query(
        "INSERT INTO energy_hour.track_link(track_id,platform,url) VALUES($1,$2,$3)",
        [track.id, platform, url]
      );
    }
    await client.query(
      "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'create-track',$2)",
      [randomUUID(), track.id]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    if (String(error?.code) === "23505") return json(409, { error: "Track ID or slug already exists." });
    throw error;
  } finally {
    client.release();
  }
  return json(201, { track: { id: track.id, title: track.title, slug: track.slug, status: "draft" } });
}

async function uploadUrl(event, trackId) {
  const bytes = decodeBody(event);
  let input;
  try { input = JSON.parse(bytes.toString("utf8")); } catch { return json(400, { error: "Invalid JSON." }); }
  const kind = String(input.kind || "");
  const contentType = String(input.contentType || "");
  if (!["audio","cover","thumbnail","lyrics"].includes(kind)) return json(400, { error: "Invalid upload kind." });
  const limits = {
    audio: ["audio/wav","audio/aiff","audio/x-aiff","audio/mpeg","audio/mp4","audio/x-m4a"],
    cover: ["image/jpeg","image/png","image/webp"],
    thumbnail: ["image/jpeg","image/png","image/webp"],
    lyrics: ["text/plain"]
  };
  if (!limits[kind].includes(contentType)) return json(415, { error: "Unsupported content type." });

  const { rowCount } = await getPool().query("SELECT id FROM energy_hour.track WHERE id=$1", [trackId]);
  if (!rowCount) return json(404, { error: "Track not found." });

  const uploadId = randomUUID();
  const extension = contentType === "audio/mpeg" ? "mp3" : contentType === "audio/mp4" || contentType === "audio/x-m4a" ? "m4a" : contentType === "text/plain" ? "txt" : contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : kind === "audio" ? "wav" : "jpg";
  const objectKey = `uploads/${trackId}/${uploadId}.${extension}`;
  await getPool().query(
    `INSERT INTO energy_hour.track_upload(id,track_id,kind,object_key,content_type,state)
     VALUES ($1,$2,$3,$4,$5,'requested')`,
    [uploadId, trackId, kind, objectKey, contentType]
  );
  const url = await getSignedUrl(getS3(), new PutObjectCommand({
    Bucket: required("ADMIN_UPLOAD_BUCKET"),
    Key: objectKey,
    ContentType: contentType,
    CacheControl: "no-store"
  }), { expiresIn: 900 });
  return json(200, { uploadId, objectKey, url, expiresIn: 900 });
}

async function markUploaded(event, trackId) {
  const bytes = decodeBody(event);
  let input;
  try { input = JSON.parse(bytes.toString("utf8")); } catch { return json(400, { error: "Invalid JSON." }); }
  const uploadId = String(input.uploadId || "");
  if (!/^[0-9a-f-]{36}$/i.test(uploadId)) return json(400, { error: "Invalid upload ID." });
  const result = await getPool().query(
    `UPDATE energy_hour.track_upload SET state='uploaded',updated_at=now()
     WHERE id=$1 AND track_id=$2 AND state='requested'`,
    [uploadId, trackId]
  );
  if (!result.rowCount) return json(404, { error: "Upload not found." });
  await getPool().query(
    `UPDATE energy_hour.track SET status='uploaded',updated_at=now()
     WHERE id=$1 AND status='draft'`,
    [trackId]
  );
  return json(200, { ok: true });
}

async function streamToBuffer(body) {
  const bytes = await body.transformToByteArray();
  return Buffer.from(bytes);
}

async function failUpload(trackId, uploadId, reason) {
  await getPool().query(
    `UPDATE energy_hour.track_upload SET state='failed', failure_reason=$1, updated_at=now() WHERE id=$2`,
    [reason, uploadId]
  );
  await getPool().query(
    "UPDATE energy_hour.track SET status='failed', updated_at=now() WHERE id=$1",
    [trackId]
  );
  await getPool().query(
    "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'validate-upload-failed',$2)",
    [randomUUID(), trackId]
  );
}

async function validateUpload(trackId, uploadId) {
  if (!/^[0-9a-f-]{36}$/i.test(uploadId)) return json(400, { error: "Invalid upload ID." });
  const { rows } = await getPool().query(
    "SELECT id, kind, object_key, state FROM energy_hour.track_upload WHERE id=$1 AND track_id=$2",
    [uploadId, trackId]
  );
  const upload = rows[0];
  if (!upload) return json(404, { error: "Upload not found." });
  if (upload.state === "validated") return json(200, { ok: true, state: "validated" });
  if (upload.state !== "uploaded") return json(409, { error: "Upload is not ready to validate." });

  const bucket = required("ADMIN_UPLOAD_BUCKET");
  try {
    const head = await getS3().send(new HeadObjectCommand({ Bucket: bucket, Key: upload.object_key }));
    assertUploadSize(upload.kind, head.ContentLength);

    const object = await getS3().send(new GetObjectCommand({ Bucket: bucket, Key: upload.object_key }));
    const buffer = await streamToBuffer(object.Body);
    const sha256 = sha256Hex(buffer);

    let durationSeconds = null;
    let dimensions = null;
    if (upload.kind === "audio") {
      ({ durationSeconds } = await validateAudioBuffer(buffer));
    } else if (upload.kind === "cover" || upload.kind === "thumbnail") {
      dimensions = validateImageBuffer(buffer);
    } else if (upload.kind === "lyrics") {
      assertValidUtf8Text(buffer);
    }

    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE energy_hour.track_upload SET state='validated', byte_size=$1, sha256=$2, updated_at=now() WHERE id=$3`,
        [head.ContentLength, sha256, uploadId]
      );
      if (upload.kind === "audio") {
        await client.query(
          "UPDATE energy_hour.track SET audio_object_key=$1, duration_seconds=$2, updated_at=now() WHERE id=$3",
          [upload.object_key, durationSeconds, trackId]
        );
      } else if (upload.kind === "cover") {
        await client.query(
          "UPDATE energy_hour.track SET cover_object_key=$1, updated_at=now() WHERE id=$2",
          [upload.object_key, trackId]
        );
      } else if (upload.kind === "thumbnail") {
        await client.query(
          "UPDATE energy_hour.track SET thumbnail_object_key=$1, updated_at=now() WHERE id=$2",
          [upload.object_key, trackId]
        );
      }
      await client.query(
        "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'validate-upload',$2)",
        [randomUUID(), trackId]
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    return json(200, { ok: true, state: "validated", byteSize: head.ContentLength, sha256, durationSeconds, dimensions });
  } catch (error) {
    const reason = error instanceof ValidationError ? error.message : "Filen kunde inte valideras.";
    if (!(error instanceof ValidationError)) console.error("Upload validation error", error);
    await failUpload(trackId, uploadId, reason);
    return json(422, { error: reason });
  }
}

export async function handle(event = {}) {
  const method = String(event.httpMethod || "GET").toUpperCase();
  const path = String(event.path || "/").replace(/\/+$/, "") || "/";
  if (method === "GET" && path === "/health") return json(200, { ok: true });
  if (method === "GET" && (path === "/" || path === "/admin")) {
    return { statusCode: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }, body: adminHtml };
  }
  if (method === "POST" && path === "/api/login/start") return loginStart(event);
  if (method === "POST" && path === "/api/login/verify") return loginVerify(event);

  const session = auth(event);
  if (!session) return json(401, { error: "Sign in required." });
  if (method === "GET" && path === "/api/session") return json(200, { ok: true, email: session.email });
  if (method === "GET" && path === "/api/tracks") return listTracks();
  if (method === "POST" && path === "/api/tracks") return createTrack(event);
  const uploadMatch = path.match(/^\/api\/tracks\/([^/]+)\/upload-url$/);
  if (method === "POST" && uploadMatch) return uploadUrl(event, uploadMatch[1]);
  const uploadedMatch = path.match(/^\/api\/tracks\/([^/]+)\/uploaded$/);
  if (method === "POST" && uploadedMatch) return markUploaded(event, uploadedMatch[1]);
  const validateMatch = path.match(/^\/api\/tracks\/([^/]+)\/uploads\/([^/]+)\/validate$/);
  if (method === "POST" && validateMatch) return validateUpload(validateMatch[1], validateMatch[2]);
  if (method === "GET" && path === "/") return json(200, { ok: true, ui: "/admin" });
  return json(404, { error: "Not found." });
}
