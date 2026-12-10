#!/usr/bin/env node
// Moves published playlists from media.the-energy-hour.com to media.trakks.org.
// Both hosts serve the same bucket, so only the URLs in playlist.json change.
// media-job and admin keep entries on either host valid; new and changed
// entries are written on media.trakks.org, so running this once is enough.
//
//   AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... node scripts/rebase-playlists.mjs          # dry run
//   AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... node scripts/rebase-playlists.mjs --apply
//
// Run it while Trakks Admin's "Jobb" shows nothing in progress: media-job
// rewrites a playlist when it publishes a track. Each file is re-read just
// before it is written and skipped if it changed in between. It is safe to
// run again; a second dry run should report nothing to change.
import {
  GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client
} from "@aws-sdk/client-s3";

const FROM = "https://media.the-energy-hour.com/";
const TO = "https://media.trakks.org/";
const bucket = process.env.MEDIA_BUCKET || "the-energy-hour-media";
const apply = process.argv.includes("--apply");

const s3 = new S3Client({
  region: "fr-par",
  endpoint: "https://s3.fr-par.scw.cloud",
  forcePathStyle: false
});

const keys = [];
let token;
do {
  const page = await s3.send(new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }));
  for (const object of page.Contents || []) {
    if (/^(?:[a-z0-9]+(?:-[a-z0-9]+)*\/)?playlist\.json$/.test(object.Key)) keys.push(object.Key);
  }
  token = page.IsTruncated ? page.NextContinuationToken : undefined;
} while (token);

let changed = 0;
for (const key of keys.sort()) {
  const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const body = await object.Body.transformToString("utf8");
  const tracks = JSON.parse(body);
  if (!Array.isArray(tracks)) throw new Error(`${key} is not a list`);
  const count = body.split(FROM).length - 1;
  if (!count) {
    console.log(`${key}: ${tracks.length} tracks, nothing to change`);
    continue;
  }
  const next = body.split(FROM).join(TO);
  JSON.parse(next);
  changed++;
  if (!apply) {
    console.log(`${key}: ${tracks.length} tracks, would change ${count} URLs`);
    continue;
  }
  const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
  if (head.ETag !== object.ETag) {
    console.log(`${key}: changed while reading, skipped; run again`);
    continue;
  }
  await s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: next,
    ContentType: object.ContentType || "application/json; charset=utf-8",
    CacheControl: object.CacheControl || "no-cache"
  }));
  console.log(`${key}: ${tracks.length} tracks, changed ${count} URLs`);
}

console.log(`${keys.length} playlists, ${changed} ${apply ? "changed" : "to change"}.${apply || !changed ? "" : " Run with --apply to write."}`);
