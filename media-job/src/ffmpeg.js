import { spawn } from "node:child_process";
import { AUDIO_BITRATE, ProcessingError, parseEbur128Summary } from "./service.js";

const ARTIST = "The Energy Hour";

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stderr);
      else reject(new ProcessingError(`${command} exited with code ${code}: ${stderr.trim().slice(0, 500)}`));
    });
  });
}

/**
 * Measures a file's integrated loudness and true peak with ffmpeg's ebur128
 * filter (analysis only: its output is discarded). Only the first
 * audio stream is read; a file without one gets a clear ProcessingError.
 */
export async function measureLoudness(filePath) {
  if (!(await hasAudioStream(filePath))) throw new ProcessingError("Ljudfilen saknar ett användbart ljudspår.");
  const log = await run("ffmpeg", [
    "-hide_banner", "-nostats", "-i", filePath, "-map", "0:a:0", "-vn", "-sn", "-dn",
    "-af", "ebur128=peak=true:framelog=quiet",
    "-f", "null", "-"
  ]);
  return parseEbur128Summary(log);
}

async function hasAudioStream(filePath) {
  let stdout = "";
  const ok = await new Promise((resolve, reject) => {
    const child = spawn("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=index", "-of", "csv=p=0", filePath]);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve(code === 0));
  });
  return ok && stdout.trim() !== "";
}

export async function probeDurationSeconds(filePath) {
  let stdout = "";
  await new Promise((resolve, reject) => {
    const child = spawn("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", filePath]);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new ProcessingError(`ffprobe exited with code ${code}`))));
  });
  const seconds = Number.parseFloat(stdout.trim());
  if (!Number.isFinite(seconds)) throw new ProcessingError("ffprobe could not determine the duration.");
  return seconds;
}

// Fraunhofer's encoder when this ffmpeg has it (the job image is built with
// it, see media-job/Dockerfile), else ffmpeg's own: that one adds erratic
// true peaks of 2-4 dB, which the verify step then has to give back.
// MEDIA_JOB_AAC_ENCODER overrides the choice.
let aacEncoderPromise;
export function aacEncoder() {
  if (process.env.MEDIA_JOB_AAC_ENCODER) return Promise.resolve(process.env.MEDIA_JOB_AAC_ENCODER);
  aacEncoderPromise ??= new Promise((resolve) => {
    let stdout = "";
    const child = spawn("ffmpeg", ["-hide_banner", "-encoders"], { stdio: ["ignore", "pipe", "ignore"] });
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.on("error", () => resolve("aac"));
    child.on("close", () => resolve(/\blibfdk_aac\b/.test(stdout) ? "libfdk_aac" : "aac"));
  });
  return aacEncoderPromise;
}

export async function probeSampleRate(filePath) {
  let stdout = "";
  await new Promise((resolve, reject) => {
    const child = spawn("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=sample_rate", "-of", "csv=p=0", filePath]);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new ProcessingError(`ffprobe exited with code ${code}`))));
  });
  const rate = Number.parseInt(stdout.trim(), 10);
  if (!Number.isFinite(rate) || rate <= 0) throw new ProcessingError("ffprobe could not determine the sample rate.");
  return rate;
}

/**
 * The audio filter chain for one render: the static gain, and with
 * limiterDbtp a true-peak limiter at that threshold. The limiter runs on 4x
 * oversampled audio (so sample peaks there are true peaks) with 5 ms
 * look-ahead, 80 ms release and no automatic make-up gain, then the audio
 * goes back to its own sample rate.
 */
export function audioFilterChain({ gainDb = 0, limiterDbtp = null, sampleRate = null }) {
  const filters = [];
  if (limiterDbtp !== null) filters.push("aformat=sample_fmts=fltp");
  if (gainDb) filters.push(`volume=${gainDb.toFixed(2)}dB`);
  if (limiterDbtp !== null) {
    if (!sampleRate) throw new ProcessingError("The limiter needs the source sample rate.");
    const limit = Math.pow(10, limiterDbtp / 20).toFixed(5);
    filters.push(
      "aresample=192000:filter_size=64:cutoff=0.97",
      `alimiter=limit=${limit}:attack=5:release=80:level=0:asc=1:latency=1`,
      `aresample=${sampleRate}:filter_size=64:cutoff=0.97`
    );
  }
  return filters.join(",");
}

/**
 * Turns a source audio file into the published file:
 * - mode "encode": re-encodes to AAC-LC at AUDIO_BITRATE, applying the gain
 *   (and limiter, see audioFilterChain) in the same pass.
 * - mode "remux": stream-copies the audio only, with fast start for m4a.
 * Metadata is stripped and replaced with just title/artist.
 */
export async function renderAudio(sourcePath, targetPath, { mode, format, title, gainDb = 0, limiterDbtp = null, sampleRate = null }) {
  const args = ["-v", "error", "-y", "-i", sourcePath, "-map", "0:a:0", "-vn"];
  if (mode === "encode") {
    const chain = audioFilterChain({ gainDb, limiterDbtp, sampleRate });
    if (chain) args.push("-af", chain);
    args.push("-c:a", await aacEncoder(), "-b:a", String(AUDIO_BITRATE));
  } else {
    args.push("-c", "copy");
  }
  args.push("-map_metadata", "-1", "-map_chapters", "-1", "-metadata", `title=${title}`, "-metadata", `artist=${ARTIST}`);
  if (format === "m4a") args.push("-movflags", "+faststart", "-f", "mp4");
  else args.push("-id3v2_version", "3", "-f", "mp3");
  args.push(targetPath);
  await run("ffmpeg", args);
}

// Low rate is enough for a loudness curve and keeps memory small: a
// four-minute track is about 4 MB of samples.
export const ENERGY_SAMPLE_RATE = 8000;

/**
 * Decodes any audio file to mono 16-bit PCM at ENERGY_SAMPLE_RATE, for
 * buildEnergyCurve in service.js.
 */
export async function decodeMonoPcm(filePath, sampleRate = ENERGY_SAMPLE_RATE) {
  const chunks = [];
  await new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", ["-v", "error", "-i", filePath, "-map", "0:a:0", "-ac", "1", "-ar", String(sampleRate), "-f", "s16le", "-"]);
    let stderr = "";
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new ProcessingError(`ffmpeg exited with code ${code}: ${stderr.trim().slice(0, 500)}`))));
  });
  // Copied into a fresh, aligned buffer: Buffer.concat may return a slice
  // of Node's shared pool at an odd offset, which Int16Array rejects.
  const bytes = new Uint8Array(Buffer.concat(chunks));
  return new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
}
