import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";

// Kept in sync with public/playlist.schema.json (see
// test/playlist-schema-sync.test.js) rather than read across the package
// boundary at runtime, so the Docker image stays self-contained.
const schema = JSON.parse(readFileSync(new URL("./playlist-schema.json", import.meta.url), "utf8"));

const ajv = new Ajv2020({ allErrors: true });
const validateEntry = ajv.compile(schema.items);

/**
 * Validates one playlist.json entry against public/playlist.schema.json
 * before it is published (see docs/TRACK_UPLOAD_PLAN.md, "Validering mot
 * playlist.schema.json innan något publiceras"). Returns a list of
 * human-readable error strings; empty if valid.
 */
export function validatePlaylistEntry(entry) {
  if (validateEntry(entry)) return [];
  return (validateEntry.errors || []).map((error) => `${error.instancePath || "(root)"} ${error.message}`);
}
