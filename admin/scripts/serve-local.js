// Local dev server: wraps src/handler.js's handle() in real HTTP, so the
// admin UI at http://127.0.0.1:4174 works end to end against
// compose.local.yaml (run scripts/migrate-local.sh first). Sets the same
// fixed local credentials migrate-local.sh and compose.local.yaml use, so
// `npm run serve` works with no manual setup - only override an env var if
// you need something different.
process.env.ADMIN_DATABASE_URL ||= "postgresql://energy_hour_app:apppw@127.0.0.1:5434/energy_hour";
process.env.ADMIN_DATABASE_SSL ||= "off";
process.env.ADMIN_S3_REGION ||= "us-east-1";
process.env.ADMIN_S3_ENDPOINT ||= "http://127.0.0.1:8791";
process.env.ADMIN_S3_ACCESS_KEY ||= "local-storage";
process.env.ADMIN_S3_SECRET_KEY ||= "local-storage-only";
process.env.ADMIN_UPLOAD_BUCKET ||= "the-energy-hour-admin-local";
process.env.ADMIN_MEDIA_BUCKET ||= "the-energy-hour-media-local";
process.env.ADMIN_MEDIA_PUBLIC_BASE_URL ||= "http://127.0.0.1:8791/the-energy-hour-media-local";
// "localhost", not the literal "127.0.0.1": Vite's dev server (`npx vite`,
// see the fix for this in README/this file's own comments) only binds to
// the IPv6/"localhost" loopback by default, not 127.0.0.1, unless started
// with --host - confirmed the literal IP address gets ERR_CONNECTION_REFUSED.
process.env.ADMIN_SITE_BASE_URL ||= "http://localhost:5173";
process.env.ADMIN_SESSION_SECRET ||= "local-dev-session-secret";
process.env.ADMIN_EMAIL ||= "admin@example.com";
process.env.ADMIN_PASSPHRASE ||= "local-dev-passphrase";
process.env.ADMIN_LOCAL_DEV ||= "1";
// ADMIN_TEM_SECRET_KEY is intentionally left unset: src/handler.js's
// sendEmail() logs the sign-in code to this console instead of sending a
// real email when it is missing, which is only possible locally - the
// production secret is always set via Terraform.

import http from "node:http";
import { S3Client, CreateBucketCommand, PutBucketCorsCommand, PutBucketPolicyCommand } from "@aws-sdk/client-s3";
import { handle } from "../src/handler.js";

async function ensureBucket() {
  const s3 = new S3Client({
    region: process.env.ADMIN_S3_REGION,
    endpoint: process.env.ADMIN_S3_ENDPOINT,
    forcePathStyle: true,
    credentials: { accessKeyId: process.env.ADMIN_S3_ACCESS_KEY, secretAccessKey: process.env.ADMIN_S3_SECRET_KEY }
  });
  await s3.send(new CreateBucketCommand({ Bucket: process.env.ADMIN_UPLOAD_BUCKET })).catch(() => {});
  // "Publicera" (submit) writes directly to the media bucket (playlist.json
  // and lyrics/<slug>.txt) from the admin backend itself - a server-to-S3
  // call, so that write doesn't need CORS. The site itself, though, reads
  // playlist.json straight from here via a browser fetch (see
  // VITE_MEDIA_BASE_URL in src/app.js), so it needs the same CORS rule and
  // public-read policy as the real media bucket (deploy/infra/media.tf) for
  // local end-to-end testing of "Öppna i appen".
  await s3.send(new CreateBucketCommand({ Bucket: process.env.ADMIN_MEDIA_BUCKET })).catch(() => {});
  await s3.send(new PutBucketCorsCommand({
    Bucket: process.env.ADMIN_MEDIA_BUCKET,
    CORSConfiguration: {
      CORSRules: [{ AllowedMethods: ["GET", "HEAD"], AllowedOrigins: ["*"], AllowedHeaders: ["*"], MaxAgeSeconds: 3600 }]
    }
  })).catch(() => {});
  await s3.send(new PutBucketPolicyCommand({
    Bucket: process.env.ADMIN_MEDIA_BUCKET,
    Policy: JSON.stringify({
      Version: "2012-10-17",
      Statement: [{ Effect: "Allow", Principal: "*", Action: "s3:GetObject", Resource: `arn:aws:s3:::${process.env.ADMIN_MEDIA_BUCKET}/*` }]
    })
  })).catch(() => {});
  // The admin UI puts the file straight to this bucket's presigned URL,
  // which is cross-origin from the admin UI's own http://127.0.0.1:4174
  // (deploy/infra/admin.tf has the production equivalent, scoped to
  // admin_hostname; a wildcard is fine here since this bucket only exists
  // for local testing).
  await s3.send(new PutBucketCorsCommand({
    Bucket: process.env.ADMIN_UPLOAD_BUCKET,
    CORSConfiguration: {
      CORSRules: [{ AllowedMethods: ["PUT"], AllowedOrigins: ["*"], AllowedHeaders: ["*"], MaxAgeSeconds: 3600 }]
    }
  })).catch(() => {});
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function main() {
  await ensureBucket();

  http.createServer(async (req, res) => {
    try {
      const body = await readBody(req);
      const result = await handle({
        httpMethod: req.method,
        path: req.url.split("?")[0],
        headers: req.headers,
        body: body.toString("utf8"),
        isBase64Encoded: false
      });
      res.writeHead(result.statusCode, result.headers || {});
      res.end(result.isBase64Encoded ? Buffer.from(result.body || "", "base64") : (result.body || ""));
    } catch (error) {
      console.error("Request failed:", error);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Internal error." }));
    }
  }).listen(4174, "127.0.0.1", () => console.log("http://127.0.0.1:4174"));
}

main();
