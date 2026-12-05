#!/usr/bin/env node
// Runs the media job's loudness normalisation (src/loudness.js) on local
// files, without the database or buckets, and prints before/after loudness
// and the wall-clock time of each pass. For checking the processing on real
// masters and for timing it on a given machine.
//
//   node media-job/scripts/normalize-local.mjs [--out DIR] [--no-limiter] FILE...
//
// Without --out the encoded files go to a temporary folder that is removed
// afterwards.
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { renderNormalizedAudio } from "../src/loudness.js";
import { planAudioAction } from "../src/service.js";

const CONTENT_TYPES = { ".wav": "audio/wav", ".aif": "audio/aiff", ".aiff": "audio/aiff", ".m4a": "audio/mp4", ".mp3": "audio/mpeg" };

const args = process.argv.slice(2);
let outDir = null;
const outIndex = args.indexOf("--out");
if (outIndex !== -1) [, outDir] = args.splice(outIndex, 2);
const noLimiterIndex = args.indexOf("--no-limiter");
const limiter = noLimiterIndex === -1;
if (!limiter) args.splice(noLimiterIndex, 1);
if (!args.length) {
  console.error("Usage: normalize-local.mjs [--out DIR] [--no-limiter] FILE...");
  process.exit(2);
}

const workDir = outDir ? path.resolve(outDir) : await mkdtemp(path.join(tmpdir(), "normalize-local-"));
await mkdir(workDir, { recursive: true });
const fmt = (value, digits = 1) => (Number.isFinite(value) ? value.toFixed(digits) : String(value));
const rows = [];
try {
  for (const file of args) {
    const name = path.basename(file, path.extname(file));
    const plan = planAudioAction(CONTENT_TYPES[path.extname(file).toLowerCase()]);
    const target = path.join(workDir, `${name}.normalized.${plan.format}`);
    try {
      const report = await renderNormalizedAudio(file, target, { ...plan, title: name, limiter });
      console.log(JSON.stringify({ file: path.basename(file), report }));
      const t = report.timingsMs;
      rows.push([
        path.basename(file), fmt(report.durationSeconds, 0), fmt(report.input.integratedLufs), fmt(report.input.truePeakDbtp),
        fmt(report.gainDb, 2), report.limitedBy, report.limiter.thresholdDbtp === null ? "-" : fmt(report.limiter.thresholdDbtp, 2), report.encoder, fmt(report.output.integratedLufs), fmt(report.output.truePeakDbtp, 2),
        report.attempts.length, fmt(t.measure / 1000), fmt(t.encode.reduce((a, b) => a + b, 0) / 1000),
        fmt(t.verify.reduce((a, b) => a + b, 0) / 1000), fmt(t.total / 1000), `${fmt(report.durationSeconds / (t.total / 1000), 0)}x`
      ]);
    } catch (error) {
      console.error(`${path.basename(file)}: ${error.message}`);
      rows.push([path.basename(file), "fel", error.message]);
    }
  }
} finally {
  if (!outDir) await rm(workDir, { recursive: true, force: true });
}

const header = ["file", "s", "in LUFS", "in dBTP", "gain dB", "limited by", "limiter dBTP", "encoder", "out LUFS", "out dBTP", "tries", "measure s", "encode s", "verify s", "total s", "realtime"];
console.log(`\n| ${header.join(" | ")} |\n|${header.map(() => "---").join("|")}|`);
for (const row of rows) console.log(`| ${row.join(" | ")} |`);
