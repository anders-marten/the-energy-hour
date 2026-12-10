#!/usr/bin/env node
// Moves published playlists from media.the-energy-hour.com to media.trakks.org.
// Both hosts serve the same bucket, so only the URLs in playlist.json change.
// media-job and admin keep entries on either host valid; new and changed
// entries are written on media.trakks.org, so running this once is enough.
//
//   AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... node scripts/rebase-playlists.mjs          # dry run
//   AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... node scripts/rebase-playlists.mjs --apply
//   ... node scripts/rebase-playlists.mjs [--apply] the-energy-hour hjalmar funkma
//
// Run it while Trakks Admin's "Jobb" shows nothing in progress: media-job
// rewrites a playlist when it publishes a track. Each file is re-read just
// before it is written and skipped if it changed in between. It is safe to
// run again; a second dry run should report nothing to change.
import {
  GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client
} from "@aws-sdk/client-s3";

const FROM = "https://media.the-energy-hour.com/";
const TO = "https://media.trakks.org/";
const bucket = process.env.MEDIA_BUCKET || "the-energy-hour-media";
const apply = process.argv.includes("--apply");

// The Scaleway keys are passed explicitly so an AWS_PROFILE in the shell
// cannot win over them. Use "<access key>@<project id>" when the key's
// default project is not the bucket's, as the Scaleway provider does.
if (!process.env.AWS_ACCESS_KEY_ID || !process.env.AWS_SECRET_ACCESS_KEY) {
  throw new Error("Set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY to Scaleway keys.");
}
const s3 = new S3Client({
  region: "fr-par",
  endpoint: "https://s3.fr-par.scw.cloud",
  forcePathStyle: false,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
  }
});

// Playlists live at <slug>/playlist.json, plus The Energy Hour's legacy root
// playlist.json. Listing the bucket needs rights the CLI profile may not have,
// so the artists are named instead: pass slugs to override the default list.
const slugs = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const artists = slugs.length ? slugs : ["the-energy-hour", "hjalmar", "funkma"];
const keys = [];
for (const key of ["playlist.json", ...artists.map((slug) => `${slug}/playlist.json`)]) {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    keys.push(key);
  } catch (error) {
    if (error.$metadata?.httpStatusCode !== 404) throw error;
    console.log(`${key}: not found`);
  }
}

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
