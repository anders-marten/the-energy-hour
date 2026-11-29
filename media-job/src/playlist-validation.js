import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";

// Kept in sync with public/playlist.schema.json (see
// test/playlist-schema-sync.test.js) rather than read across the package
// boundary at runtime, so the Docker image stays self-contained.
const schema = JSON.parse(readFileSync(new URL("./playlist-schema.json", import.meta.url), "utf8"));

const ajv = new Ajv2020({ allErrors: true });

// The committed schema's cover/thumbnail/lyrics/audio patterns are anchored
// to the real production media domain - that is also a genuine safety
// check (an entry's URLs must point at wherever this deployment actually
// publishes media, not some unrelated host), not just a hardcoded string
// to satisfy. Retargeting the compiled validator's patterns to whatever
// `mediaBase` is actually configured (see MEDIA_PUBLIC_BASE in
// handler.js) keeps that same invariant true when testing locally against
// a different (e.g. local RustFS) media base, without ever changing the
// committed schema file itself - in production MEDIA_JOB_PUBLIC_BASE_URL
// is unset, mediaBase equals PRODUCTION_MEDIA_BASE, and nothing changes.
const PRODUCTION_MEDIA_BASE = "https://media.the-energy-hour.com";
const URL_PATTERN_PROPERTIES = ["cover", "thumbnail", "lyrics", "audio", "energy"];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function retargetSchema(mediaBase) {
  if (mediaBase === PRODUCTION_MEDIA_BASE) return schema;
  const fromPattern = escapeRegExp(PRODUCTION_MEDIA_BASE);
  const toPattern = escapeRegExp(mediaBase);
  const retargeted = JSON.parse(JSON.stringify(schema));
  for (const key of URL_PATTERN_PROPERTIES) {
    const property = retargeted.items.properties[key];
    if (property?.pattern) property.pattern = property.pattern.split(fromPattern).join(toPattern);
  }
  return retargeted;
}

const validators = new Map();
function compiledValidatorFor(mediaBase) {
  let validate = validators.get(mediaBase);
  if (!validate) {
    validate = ajv.compile(retargetSchema(mediaBase).items);
    validators.set(mediaBase, validate);
  }
  return validate;
}

/**
 * Validates one playlist.json entry against public/playlist.schema.json
 * before it is published (see docs/TRACK_UPLOAD_PLAN.md, "Validering mot
 * playlist.schema.json innan något publiceras"). `mediaBase` must match
 * the base URL the entry's own URLs were actually built with (see
 * buildPlaylistEntry in service.js); defaults to the real production
 * domain. Returns a list of human-readable error strings; empty if valid.
 */
export function validatePlaylistEntry(entry, mediaBase = PRODUCTION_MEDIA_BASE) {
  const validate = compiledValidatorFor(mediaBase);
  if (validate(entry)) return [];
  return (validate.errors || []).map((error) => `${error.instancePath || "(root)"} ${error.message}`);
}
