import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

// media-job/src/playlist-schema.json is a deliberate copy of
// public/playlist.schema.json (see src/playlist-validation.js for why: the
// Docker image only bundles media-job/, not public/). This test fails loudly
// if the copy drifts instead of silently validating against a stale schema.
test("playlist-schema.json matches public/playlist.schema.json", () => {
  const bundled = readFileSync(new URL("../src/playlist-schema.json", import.meta.url), "utf8");
  const canonical = readFileSync(path.join(import.meta.dirname, "..", "..", "public", "playlist.schema.json"), "utf8");
  assert.equal(bundled, canonical);
});
