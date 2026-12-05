import { performance } from "node:perf_hooks";
import { measureLoudness, renderAudio, probeDurationSeconds } from "./ffmpeg.js";
import {
  LOUDNESS_TARGET_LUFS, TRUE_PEAK_CEILING_DBTP, MAX_ENCODE_ATTEMPTS, ProcessingError,
  planLoudnessGain, gainAfterOvershoot
} from "./service.js";

// Bumped when the processing below changes meaning, so stored reports
// (track_upload.audio_processing) can be told apart. 1: measured with
// loudnorm (never deployed); 2: measured with ebur128.
export const LOUDNESS_REPORT_VERSION = 2;

const elapsed = (start) => Math.round(performance.now() - start);

/**
 * Loudness-normalises and encodes one source file:
 * 1. measures integrated loudness and true peak (ebur128, analysis only),
 * 2. encodes with one static gain (see planLoudnessGain),
 * 3. measures the encoded file and, if the encoder pushed its true peak
 *    over the ceiling, encodes again from the original with less gain.
 *
 * Returns a report for debugging: measurements, the gain applied, every
 * attempt and wall-clock time per pass. A ProcessingError carries the
 * partial report as error.report.
 */
export async function renderNormalizedAudio(sourcePath, targetPath, { mode, format, title }) {
  const totalStart = performance.now();
  const report = {
    version: LOUDNESS_REPORT_VERSION,
    targetLufs: LOUDNESS_TARGET_LUFS,
    ceilingDbtp: TRUE_PEAK_CEILING_DBTP,
    input: null,
    gainDb: null,
    limitedBy: null,
    attempts: [],
    output: null,
    timingsMs: { measure: null, encode: [], verify: [], total: null }
  };
  try {
    let start = performance.now();
    report.input = await measureLoudness(sourcePath);
    report.timingsMs.measure = elapsed(start);
    report.durationSeconds = await probeDurationSeconds(sourcePath);

    const plan = planLoudnessGain(report.input);
    let gainDb = plan.gainDb;
    report.limitedBy = plan.limitedBy;

    for (let attempt = 1; attempt <= MAX_ENCODE_ATTEMPTS; attempt += 1) {
      start = performance.now();
      await renderAudio(sourcePath, targetPath, { mode, format, title, gainDb });
      report.timingsMs.encode.push(elapsed(start));

      start = performance.now();
      const output = await measureLoudness(targetPath);
      report.timingsMs.verify.push(elapsed(start));
      report.attempts.push({ gainDb, truePeakDbtp: output.truePeakDbtp, integratedLufs: output.integratedLufs });

      const lowerGain = gainAfterOvershoot(gainDb, output.truePeakDbtp);
      if (lowerGain === null) {
        report.gainDb = gainDb;
        report.output = output;
        return report;
      }
      gainDb = lowerGain;
      report.limitedBy = "true-peak";
    }
    const last = report.attempts[report.attempts.length - 1];
    throw new ProcessingError(
      `Den kodade filens topp (${last.truePeakDbtp.toFixed(2)} dBTP) ligger över taket ${TRUE_PEAK_CEILING_DBTP} dBTP efter ${MAX_ENCODE_ATTEMPTS} försök.`
    );
  } catch (error) {
    if (error && typeof error === "object") error.report = report;
    throw error;
  } finally {
    report.timingsMs.total = elapsed(totalStart);
  }
}
