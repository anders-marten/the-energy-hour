import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { renderAudio, probeDurationSeconds, measureLoudness, audioFilterChain } from "../src/ffmpeg.js";
import { renderNormalizedAudio } from "../src/loudness.js";
import { renderImage } from "../src/images.js";
import { isMoovFirst, durationsMatch, planAudioAction, ProcessingError, LOUDNESS_TARGET_LUFS, TRUE_PEAK_CEILING_DBTP, TRUE_PEAK_TOLERANCE_DB } from "../src/service.js";
import { makeWavBuffer, makePngBuffer } from "./fixtures.js";

test("encodes a WAV source to AAC-LC m4a with fast start and the right duration", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "media-job-"));
  const sourcePath = path.join(dir, "source.wav");
  const targetPath = path.join(dir, "target.m4a");
  const wav = makeWavBuffer(2.5);
  await writeFile(sourcePath, wav);

  const plan = planAudioAction("audio/wav");
  await renderAudio(sourcePath, targetPath, { ...plan, title: "Test Track" });

  const duration = await probeDurationSeconds(targetPath);
  assert.equal(durationsMatch(2.5, duration), true);
  const { readFile } = await import("node:fs/promises");
  assert.equal(isMoovFirst(await readFile(targetPath)), true);
});

test("renders cover and thumbnail at their defined target widths without upscaling", async () => {
  const png = makePngBuffer(100, 80);
  const cover = await renderImage(png, "cover");
  const thumbnail = await renderImage(png, "thumbnail");
  // Source is narrower than the 1200px cover target, so it is never upscaled.
  assert.equal(cover.width, 100);
  assert.equal(cover.height, 80);
  assert.equal(thumbnail.width, 100);
  assert.equal(thumbnail.contentType, "image/jpeg");
});

// --- Loudness normalisation, with real ffmpeg -------------------------------

// Writes a test source from an ffmpeg lavfi graph (stereo, 44.1 kHz).
// (lavfi's sine source is at 1/8 of full scale.)
async function makeSource(name, filterGraph, outputArgs = ["-c:a", "pcm_s24le"]) {
  const dir = await mkdtemp(path.join(tmpdir(), "media-job-loudness-"));
  const sourcePath = path.join(dir, name);
  const result = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", filterGraph, "-ac", "2", "-ar", "44100", ...outputArgs, sourcePath]);
  assert.equal(result.status, 0, String(result.stderr));
  return { dir, sourcePath };
}

async function normalise(sourcePath, dir, contentType = "audio/wav", { limiter = false } = {}) {
  const targetPath = path.join(dir, "target.m4a");
  const report = await renderNormalizedAudio(sourcePath, targetPath, { ...planAudioAction(contentType), title: "Loudness", limiter });
  return { report, targetPath };
}

function assertWithinCeiling(report) {
  assert.ok(report.output.truePeakDbtp <= TRUE_PEAK_CEILING_DBTP + TRUE_PEAK_TOLERANCE_DB, `true peak ${report.output.truePeakDbtp}`);
}

test("raises a quiet track with headroom to the loudness target", async () => {
  const { dir, sourcePath } = await makeSource("quiet.wav", "anoisesrc=color=pink:amplitude=0.05:duration=8:seed=1");
  const { report } = await normalise(sourcePath, dir);
  assert.equal(report.limitedBy, "loudness");
  assert.ok(report.gainDb > 3, `gain ${report.gainDb}`);
  assert.ok(Math.abs(report.output.integratedLufs - LOUDNESS_TARGET_LUFS) <= 0.5, `output ${report.output.integratedLufs}`);
  assertWithinCeiling(report);
});

test("stops a dynamic track at the true-peak ceiling, below the target", async () => {
  // Quiet noise with one near-full-scale hit: reaching -14 would clip it.
  const { dir, sourcePath } = await makeSource(
    "dynamic.wav",
    "anoisesrc=color=pink:amplitude=0.03:duration=8:seed=2,volume='if(between(t,4,4.05),30,1)':eval=frame"
  );
  const { report } = await normalise(sourcePath, dir);
  assert.equal(report.limitedBy, "true-peak");
  assert.ok(report.output.integratedLufs < LOUDNESS_TARGET_LUFS - 1, `output ${report.output.integratedLufs}`);
  assertWithinCeiling(report);
});

test("turns a loud track down to the target", async () => {
  const { dir, sourcePath } = await makeSource("loud.wav", "sine=frequency=220:duration=8,volume=6");
  const { report } = await normalise(sourcePath, dir);
  assert.ok(report.gainDb < -3, `gain ${report.gainDb}`);
  assert.ok(Math.abs(report.output.integratedLufs - LOUDNESS_TARGET_LUFS) <= 0.5, `output ${report.output.integratedLufs}`);
  assertWithinCeiling(report);
  assert.ok(report.timingsMs.measure >= 0 && report.timingsMs.encode.length === report.attempts.length);
});

test("normalises an MP3 source into AAC m4a", async () => {
  const { dir, sourcePath } = await makeSource("source.mp3", "anoisesrc=color=pink:amplitude=0.6:duration=6:seed=4", ["-c:a", "libmp3lame", "-b:a", "192k"]);
  const { report, targetPath } = await normalise(sourcePath, dir, "audio/mpeg");
  assert.ok(Math.abs(report.output.integratedLufs - LOUDNESS_TARGET_LUFS) <= 0.5);
  assert.equal(isMoovFirst(await readFile(targetPath)), true);
  assert.equal(durationsMatch(6, await probeDurationSeconds(targetPath)), true);
});

test("gives the same file when an interrupted job runs again", async () => {
  const { dir, sourcePath } = await makeSource("rerun.wav", "anoisesrc=color=pink:amplitude=0.2:duration=5:seed=5");
  const first = await normalise(sourcePath, dir);
  const firstBytes = await readFile(first.targetPath);
  const second = await normalise(sourcePath, dir);
  // Same bytes, so the content-hashed object key is the same and
  // publishIfMissing writes no duplicate.
  assert.equal(Buffer.compare(firstBytes, await readFile(second.targetPath)), 0);
  assert.equal(first.report.gainDb, second.report.gainDb);
});

test("refuses a silent file with a clear error", async () => {
  const { dir, sourcePath } = await makeSource("silent.wav", "anullsrc=duration=4");
  await assert.rejects(normalise(sourcePath, dir), (error) => error instanceof ProcessingError && /tyst/.test(error.message));
});

test("refuses a file without an audio stream with a clear error", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "media-job-loudness-"));
  const sourcePath = path.join(dir, "video-only.mp4");
  spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=duration=1:size=64x64", "-pix_fmt", "yuv420p", sourcePath]);
  await assert.rejects(measureLoudness(sourcePath), (error) => error instanceof ProcessingError && /ljudspår/.test(error.message));
});

test("ebur128 measures the same loudness and true peak as loudnorm", async () => {
  const { sourcePath } = await makeSource("agree.wav", "anoisesrc=color=pink:amplitude=0.4:duration=10:seed=6,volume='if(between(t,6,6.02),2.2,1)':eval=frame");
  const result = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", sourcePath, "-af", "loudnorm=print_format=json", "-f", "null", "-"]);
  const log = String(result.stderr);
  const loudnorm = JSON.parse(log.match(/\{[^{}]*"input_i"[^{}]*\}/g).pop());
  const measured = await measureLoudness(sourcePath);
  assert.ok(Math.abs(measured.integratedLufs - Number(loudnorm.input_i)) <= 0.1, `${measured.integratedLufs} vs ${loudnorm.input_i}`);
  assert.ok(Math.abs(measured.truePeakDbtp - Number(loudnorm.input_tp)) <= 0.1, `${measured.truePeakDbtp} vs ${loudnorm.input_tp}`);
});

test("the limiter lifts a peak-limited track by up to 2 dB and keeps the true peak at the ceiling", async () => {
  const { dir, sourcePath } = await makeSource(
    "limited.wav",
    "anoisesrc=color=pink:amplitude=0.03:duration=8:seed=2,volume='if(between(t,4,4.05),30,1)':eval=frame"
  );
  const without = (await normalise(sourcePath, dir)).report;
  const { report, targetPath } = await normalise(sourcePath, dir, "audio/wav", { limiter: true });
  assert.ok(report.limiter.enabled && report.limiter.thresholdDbtp !== null);
  assert.equal(Math.round((report.gainDb - without.gainDb) * 100) / 100, 2, "2 dB more gain");
  // Less than 2 dB louder: the burst the limiter pulls down is part of the loudness.
  assert.ok(report.output.integratedLufs - without.output.integratedLufs >= 1,
    `${report.output.integratedLufs} vs ${without.output.integratedLufs} without the limiter`);
  assertWithinCeiling(report);
  assert.equal(durationsMatch(8, await probeDurationSeconds(targetPath)), true, "the limiter's look-ahead is compensated");
});

test("an opted-out upload runs no limiter", async () => {
  const { dir, sourcePath } = await makeSource("optout.wav", "anoisesrc=color=pink:amplitude=0.03:duration=6:seed=7,volume='if(between(t,3,3.05),30,1)':eval=frame");
  const { report } = await normalise(sourcePath, dir, "audio/wav", { limiter: false });
  assert.equal(report.limiter.enabled, false);
  assert.equal(report.limiter.thresholdDbtp, null);
  assert.equal(audioFilterChain({ gainDb: -1 }), "volume=-1.00dB");
});
