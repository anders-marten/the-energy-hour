import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { renderAudio, probeDurationSeconds } from "../src/ffmpeg.js";
import { renderImage } from "../src/images.js";
import { isMoovFirst, durationsMatch, planAudioAction } from "../src/service.js";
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

test("remuxes an MP3 source without re-encoding", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "media-job-"));
  const sourcePath = path.join(dir, "source.mp3");
  const targetPath = path.join(dir, "target.mp3");
  spawnSync("ffmpeg", [
    "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
    "-c:a", "libmp3lame", "-b:a", "128k", sourcePath
  ]);

  const plan = planAudioAction("audio/mpeg");
  await renderAudio(sourcePath, targetPath, { ...plan, title: "Remuxed Track" });

  const duration = await probeDurationSeconds(targetPath);
  assert.equal(durationsMatch(2, duration), true);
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
