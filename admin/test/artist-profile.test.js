import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { validateArtistProfile, RESERVED_ARTIST_NAMES, RESERVED_ARTIST_PREFIXES } from "../src/artist-profile.js";

const profile = (fields) => ({ name: "Funkmå", slug: "funkma", ...fields });

test("an artist's slug and subdomain cannot take a name reserved for trakks.org", () => {
  for (const name of ["admin", "api", "test", "published", "www", "routing-sandbox-probe"]) {
    assert.throws(() => validateArtistProfile(profile({ slug: name })), /Sluggen .* är reserverad/);
    assert.throws(() => validateArtistProfile(profile({ subdomain: name })), /Subdomänen .* är reserverad/);
  }
  assert.equal(validateArtistProfile(profile({ slug: "admins", subdomain: "testa" })).slug, "admins");
  assert.equal(validateArtistProfile(profile({ subdomain: "" })).subdomain, null);
});

test("the admin dialog checks the same reserved names as the server", async () => {
  const html = await readFile(new URL("../public/admin.html", import.meta.url), "utf8");
  const list = (name) => JSON.parse(html.match(new RegExp(`const ${name} = (\\[[^\\]]*\\]);`))[1]);
  assert.deepEqual(list("RESERVED_ARTIST_NAMES"), RESERVED_ARTIST_NAMES);
  assert.deepEqual(list("RESERVED_ARTIST_PREFIXES"), RESERVED_ARTIST_PREFIXES);
});

test("a taken slug or subdomain names the field that is taken", async () => {
  const source = await readFile(new URL("../src/handler.js", import.meta.url), "utf8");
  assert.match(source, /error\.constraint === "artist_slug_key"\) return json\(409, \{ error: "Sluggen används redan/);
  assert.match(source, /error\.constraint === "artist_subdomain_key"\) return json\(409, \{ error: "Subdomänen används redan/);
});
