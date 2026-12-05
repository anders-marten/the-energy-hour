import { performance } from "node:perf_hooks";
import { measureLoudness, renderAudio, probeDurationSeconds, probeSampleRate, aacEncoder } from "./ffmpeg.js";
import {
  LOUDNESS_TARGET_LUFS, TRUE_PEAK_CEILING_DBTP, MAX_ENCODE_ATTEMPTS, LIMITER_ALLOWANCE_DB, ProcessingError,
  planLoudnessGain, renderAfterOvershoot
} from "./service.js";

// Bumped when the processing below changes meaning, so stored reports
// (track_upload.audio_processing) can be told apart. 1: measured with
// loudnorm (never deployed); 2: measured with ebur128; 3: with the
// optional limiter and the encoder's name.
export const LOUDNESS_REPORT_VERSION = 3;

const elapsed = (start) => Math.round(performance.now() - start);

/**
 * Loudness-normalises and encodes one source file:
 * 1. measures integrated loudness and true peak (ebur128, analysis only),
 * 2. encodes with one static gain (see planLoudnessGain) and, when that gain
 *    pushes the peaks over the ceiling, a true-peak limiter (unless the
 *    upload opted out with limiter: false),
 * 3. measures the encoded file and, if the encode pushed its true peak over
 *    the ceiling, encodes again from the original with a lower limiter
 *    threshold, or less gain when no limiter runs.
 *
 * Returns a report for debugging: measurements, the gain applied, every
 * attempt and wall-clock time per pass. A ProcessingError carries the
 * partial report as error.report.
 */
export async function renderNormalizedAudio(sourcePath, targetPath, { mode, format, title, limiter = true }) {
  const totalStart = performance.now();
  const report = {
    version: LOUDNESS_REPORT_VERSION,
    targetLufs: LOUDNESS_TARGET_LUFS,
    ceilingDbtp: TRUE_PEAK_CEILING_DBTP,
    limiter: { enabled: Boolean(limiter), allowanceDb: limiter ? LIMITER_ALLOWANCE_DB : 0, thresholdDbtp: null },
    encoder: null,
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
    report.encoder = await aacEncoder();

    const plan = planLoudnessGain(report.input, { limiter: Boolean(limiter) });
    report.limitedBy = plan.limitedBy;
    let next = { gainDb: plan.gainDb, limiterDbtp: plan.limiterDbtp };
    const sampleRate = plan.limiterDbtp !== null ? await probeSampleRate(sourcePath) : null;

    for (let attempt = 1; attempt <= MAX_ENCODE_ATTEMPTS; attempt += 1) {
      start = performance.now();
      await renderAudio(sourcePath, targetPath, { mode, format, title, ...next, sampleRate });
      report.timingsMs.encode.push(elapsed(start));

      start = performance.now();
      const output = await measureLoudness(targetPath);
      report.timingsMs.verify.push(elapsed(start));
      report.attempts.push({ ...next, truePeakDbtp: output.truePeakDbtp, integratedLufs: output.integratedLufs });

      const retry = renderAfterOvershoot(next, output.truePeakDbtp);
      if (retry === null) {
        report.gainDb = next.gainDb;
        report.limiter.thresholdDbtp = next.limiterDbtp;
        report.output = output;
        return report;
      }
      next = retry;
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
