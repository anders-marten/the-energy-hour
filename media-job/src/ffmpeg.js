import { spawn } from "node:child_process";
import { AUDIO_BITRATE, ProcessingError } from "./service.js";

const ARTIST = "The Energy Hour";

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new ProcessingError(`${command} exited with code ${code}: ${stderr.trim().slice(0, 500)}`));
    });
  });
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

/**
 * Turns a source audio file into the published file:
 * - mode "encode": re-encodes to AAC-LC at AUDIO_BITRATE (for WAV/AIFF).
 * - mode "remux": stream-copies the audio only, with fast start for m4a
 *   (for already-AAC or MP3 sources).
 * Metadata is stripped and replaced with just title/artist.
 */
export async function renderAudio(sourcePath, targetPath, { mode, format, title }) {
  const args = ["-v", "error", "-y", "-i", sourcePath, "-map", "0:a:0"];
  if (mode === "encode") {
    args.push("-c:a", "aac", "-b:a", String(AUDIO_BITRATE));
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
