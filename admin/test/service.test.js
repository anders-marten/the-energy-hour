import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { readFile } from "node:fs/promises";
import {
  validateTrackUpdate, createSession, verifySession, randomChallengeCode, challengeHash, constantTimeEqual,
  sha256Hex, assertUploadSize, validateAudioBuffer, validateImageBuffer, assertValidUtf8Text, ValidationError,
  securityHeaders, loginThrottled, LOGIN_FAILURE_LIMIT, coverPreviewKey, searchPatterns
} from "../src/service.js";

function makeWavBuffer(durationSeconds, sampleRate = 8000) {
  const numSamples = Math.round(durationSeconds * sampleRate);
  const dataSize = numSamples * 2; // 16-bit mono PCM
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([length, typeAndData, crc]);
}

function makePngBuffer(width, height) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // color type: grayscale
  const rawScanlines = Buffer.alloc((width + 1) * height, 0);
  const idatData = zlib.deflateSync(rawScanlines);
  return Buffer.concat([signature, pngChunk("IHDR", ihdr), pngChunk("IDAT", idatData), pngChunk("IEND", Buffer.alloc(0))]);
}


test("validates a metadata patch", () => {
  const patch = validateTrackUpdate({
    title: "Test",
    release: { isrc: "SEAAA1234567", barcode: "12345678" }
  });
  assert.equal(patch.title, "Test");
  assert.equal(patch.slug, "test");
});

test("composes text to NFC and keeps the slug", () => {
  const decomposed = "Na\u0308r fo\u0308rsta ljuset brinner";
  const patch = validateTrackUpdate({ title: decomposed, story: "Ma\u030arte\u0301n", release: { label: "Bo\u0308rs" } });
  assert.equal(patch.title, "När första ljuset brinner");
  assert.equal(patch.title.length, 25);
  assert.equal(patch.story, "Mårtén");
  assert.equal(patch.release.label, "Börs");
  // The URL is the same whichever way the title was typed.
  assert.equal(patch.slug, validateTrackUpdate({ title: "När första ljuset brinner" }).slug);
  assert.equal(patch.slug, "nar-forsta-ljuset-brinner");
});

test("rejects invalid metadata", () => {
  assert.throws(() => validateTrackUpdate({ title: "" }));
  assert.throws(() => validateTrackUpdate({ title: "Valid", slug: "bad slug" }));
  assert.throws(() => validateTrackUpdate({ title: "Valid", release: { isrc: "not-an-isrc" } }));
});

test("normalizes and validates release data", () => {
  const { release } = validateTrackUpdate({
    release: { type: "Single", date: "2026-11-20", label: " THE ENERGY HOUR ", isrc: "qt-af9-26-39918", barcode: "7000 7494 1161" }
  });
  assert.deepEqual(release, { type: "Single", date: "2026-11-20", label: "THE ENERGY HOUR", isrc: "QTAF92639918", barcode: "700074941161" });
  assert.deepEqual(validateTrackUpdate({ release: {} }).release, { type: "", date: "", label: "", isrc: "", barcode: "" });
  assert.throws(() => validateTrackUpdate({ release: { type: "Mixtape" } }), /releasetyp/);
  assert.throws(() => validateTrackUpdate({ release: { date: "20 nov 2026" } }), /ÅÅÅÅ-MM-DD/);
  assert.throws(() => validateTrackUpdate({ release: { barcode: "12ab" } }), /streckkod/);
});

test("accepts only https links for known platforms and drops empty ones", () => {
  const { links } = validateTrackUpdate({
    links: { spotify: " https://open.spotify.com/track/abc ", appleMusic: "", soundcloud: "https://soundcloud.com/x/y" }
  });
  assert.deepEqual(links, { spotify: "https://open.spotify.com/track/abc", soundcloud: "https://soundcloud.com/x/y" });
  assert.deepEqual(validateTrackUpdate({ links: {} }).links, {});
  assert.throws(() => validateTrackUpdate({ links: { spotify: "http://open.spotify.com/track/abc" } }), /https/);
  assert.throws(() => validateTrackUpdate({ links: { youtube: "javascript:alert(1)" } }), /https/);
  assert.throws(() => validateTrackUpdate({ links: { tidal: "not a url" } }), /Ogiltig länk för TIDAL/);
  assert.throws(() => validateTrackUpdate({ links: { myspace: "https://myspace.com/x" } }), /Okänd länktyp/);
});

test("only a remix or version can be linked to another track", () => {
  assert.equal(validateTrackUpdate({ release: { type: "Remix" } }).release.type, "Remix");
  assert.equal(validateTrackUpdate({}).remixOf, undefined);
  assert.equal(validateTrackUpdate({ remixOf: "959745685" }).remixOf, "959745685");
  assert.equal(validateTrackUpdate({ remixOf: null }).remixOf, null);
  assert.equal(validateTrackUpdate({ remixOf: "" }).remixOf, null);
  assert.equal(validateTrackUpdate({ release: { type: "Remix" }, remixOf: "a-1" }).remixOf, "a-1");
  assert.equal(validateTrackUpdate({ release: { type: "Version" }, remixOf: "a-1" }).remixOf, "a-1");
  assert.equal(validateTrackUpdate({ release: { type: "Single" }, remixOf: null }).remixOf, null);
  assert.throws(() => validateTrackUpdate({ release: { type: "Single" }, remixOf: "a-1" }), /Bara en remix/);
  assert.throws(() => validateTrackUpdate({ remixOf: "a b" }), /Ogiltig koppling/);
  assert.throws(() => validateTrackUpdate({ remixOf: { id: "a" } }), /Ogiltig koppling/);
});

test("a search for an original matches every word literally", () => {
  assert.deepEqual(searchPatterns("  hon   Hjalmar "), ["%hon%", "%Hjalmar%"]);
  assert.deepEqual(searchPatterns("100%_\\"), ["%100\\%\\_\\\\%"]);
  assert.deepEqual(searchPatterns("Ma\u030al"), ["%M\u00e5l%"]);
  assert.deepEqual(searchPatterns("   "), []);
  assert.deepEqual(searchPatterns(undefined), []);
});

test("admin HTML has fields for links, release and the featured track", async () => {
  const html = await readFile(new URL("../public/admin.html", import.meta.url), "utf8");
  for (const platform of ["spotify", "appleMusic", "youtube", "soundcloud", "tidal", "musicbrainz"]) {
    assert.match(html, new RegExp(`data-link="${platform}"`));
  }
  for (const id of ["release-type", "release-date", "release-label", "release-isrc", "release-barcode", "remix-of", "remix-of-list", "featured"]) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
});

test("derives slug from the title when no explicit slug is given", () => {
  const patch = validateTrackUpdate({ title: "Rock & Roll Night!" });
  assert.equal(patch.slug, "rock-and-roll-night");
  // handler.js's updateTrack only auto-dedupes a slug conflict (appends
  // "-2", "-3", ...) when it was derived here rather than requested by
  // name - this flag is how it tells the two cases apart.
  assert.equal(patch.slugExplicit, false);
});

test("still accepts an explicit slug override", () => {
  const patch = validateTrackUpdate({ title: "Rock & Roll Night!", slug: "custom-slug" });
  assert.equal(patch.slug, "custom-slug");
  assert.equal(patch.slugExplicit, true);
});

test("a patch only returns the fields actually present (partial update)", () => {
  assert.deepEqual(validateTrackUpdate({ teaser: "Hello" }), { teaser: "Hello" });
  assert.deepEqual(validateTrackUpdate({}), {});
});

test("admin's slugify matches scripts/site-content.js's slugify (the site computes /tracks/<slug>/ from the title the same way)", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const { slugify } = require("../../scripts/site-content.js");
  const titles = [
    "Tokyo", "Rock & Roll Night!", "Bow of love (Holiday Edit)", "Mörkrum - Hip hop remix",
    "  Leading and trailing spaces  ", "Ö Å Ä"
  ];
  for (const title of titles) {
    const patch = validateTrackUpdate({ title: title.trim() || "Fallback Title" });
    const expected = slugify(title.trim() || "Fallback Title");
    assert.equal(patch.slug, expected, `mismatch for title ${JSON.stringify(title)}`);
  }
});

test("creates and verifies signed sessions", () => {
  const now = Date.now();
  const userId = "c70abbc8-f79b-4c9f-bd59-1a417b23dd84";
  const session = createSession("secret", userId, now);
  assert.equal(verifySession("secret", session, now)?.userId, userId);
  assert.equal(verifySession("secret", session, now + 9 * 60 * 60 * 1000), null);
});

test("challenge codes are six digits and hashes compare", () => {
  for (let i = 0; i < 20; i++) assert.match(randomChallengeCode(), /^\d{6}$/);
  const expected = challengeHash("secret", "challenge-a", "123456");
  assert.equal(constantTimeEqual(expected, challengeHash("secret", "challenge-a", "123456")), true);
  assert.equal(constantTimeEqual(expected, challengeHash("secret", "challenge-a", "654321")), false);
  assert.equal(constantTimeEqual(expected, challengeHash("secret", "challenge-b", "123456")), false);
});

test("sha256Hex hashes consistently", () => {
  assert.equal(sha256Hex(Buffer.from("hello")), sha256Hex(Buffer.from("hello")));
  assert.notEqual(sha256Hex(Buffer.from("hello")), sha256Hex(Buffer.from("world")));
});

test("rejects empty and oversized uploads", () => {
  assert.throws(() => assertUploadSize("cover", 0), ValidationError);
  assert.throws(() => assertUploadSize("cover", 21 * 1024 * 1024), ValidationError);
  assert.doesNotThrow(() => assertUploadSize("cover", 1024));
});

test("validates real audio and rejects non-audio content", async () => {
  const wav = makeWavBuffer(2.5);
  const { durationSeconds } = await validateAudioBuffer(wav);
  assert.equal(durationSeconds, 2.5);
  await assert.rejects(validateAudioBuffer(Buffer.from("not an audio file at all")), ValidationError);
});

test("validates real images and rejects non-image content", () => {
  const dimensions = validateImageBuffer(makePngBuffer(100, 80));
  assert.equal(dimensions.width, 100);
  assert.equal(dimensions.height, 80);
  assert.throws(() => validateImageBuffer(Buffer.from("not an image")), ValidationError);
});

test("rejects images below the minimum dimension", () => {
  assert.throws(() => validateImageBuffer(makePngBuffer(10, 10)), ValidationError);
});

test("accepts valid UTF-8 lyrics and rejects invalid byte sequences", () => {
  assert.doesNotThrow(() => assertValidUtf8Text(Buffer.from("Hej då, värld! 日本語", "utf8")));
  assert.throws(() => assertValidUtf8Text(Buffer.from([0xff, 0xfe, 0xfd])), ValidationError);
});

test("a remix is marked up with schema.org's production type, not a release type", async () => {
  const { trackPage } = await import("../src/track-page.js");
  const page = (type) => trackPage({ id: "a", title: "A", links: {}, release: { type } }, { slug: "a" });
  assert.match(page("Remix"), /"albumProductionType":\s*"https:\/\/schema\.org\/RemixAlbum"/);
  assert.doesNotMatch(page("Remix"), /RemixRelease/);
  assert.match(page("Single"), /schema\.org\/SingleRelease/);
  assert.doesNotMatch(page("Version"), /VersionRelease|albumProductionType/);
});

test("shared track-page renderer accepts explicit slug and lyrics data", async () => {
  const { trackPage } = await import("../src/track-page.js");
  const html = trackPage({
    title: "Test Track",
    teaser: "A teaser",
    story: "A story",
    lyricsText: "",
    credits: "",
    cover: "",
    thumbnail: "",
    audio: "",
    duration: 125,
    release: null,
    links: {}
  }, { slug: "test-track", lyricsText: "First line\n\nSecond line" });

  assert.match(html, /<link rel="canonical" href="https:\/\/the-energy-hour\.com\/tracks\/test-track\/">/);
  assert.match(html, /<h1>Test Track<\/h1>/);
  assert.match(html, /<h2>Lyrics<\/h2>/);
  assert.match(html, /First line/);
  assert.doesNotMatch(html, /<nav class="tracks"/);
  assert.doesNotMatch(html, /Listen on/);
});

test("track page keeps a plain audio element and adds the waveform player only with an energy curve", async () => {
  const { trackPage } = await import("../src/track-page.js");
  const audio = "https://media.the-energy-hour.com/1-abcd1234.m4a";
  const withEnergy = trackPage({ title: "Wave", audio, duration: 245, energy: "https://media.the-energy-hour.com/1-energy-abcd1234.json" }, { slug: "wave" });
  // Crawlers and no-JS visitors still get the audio file in the HTML.
  assert.match(withEnergy, /<audio controls preload="none" src="https:\/\/media\.the-energy-hour\.com\/1-abcd1234\.m4a">/);
  assert.match(withEnergy, /<div class="player" data-energy="https:\/\/media\.the-energy-hour\.com\/1-energy-abcd1234\.json" data-duration="245">/);
  assert.match(withEnergy, /<script>\(\(\) => \{/);

  const withoutEnergy = trackPage({ title: "Plain", audio }, { slug: "plain" });
  assert.match(withoutEnergy, /<div class="player"><audio controls/);
  assert.doesNotMatch(withoutEnergy, /data-energy|<script>\(\(\)/);

  const badEnergy = trackPage({ title: "Bad", audio, energy: "javascript:alert(1)" }, { slug: "bad" });
  assert.doesNotMatch(badEnergy, /data-energy/);
});

test("track page links to its neighbours and to the streaming services", async () => {
  const { trackPage } = await import("../src/track-page.js");
  const html = trackPage({
    id: "t 1",
    title: "Middle",
    teaser: "",
    story: "",
    audio: "",
    links: { spotify: "https://open.spotify.com/track/abc", soundcloud: "https://soundcloud.com/x/middle", youtube: "javascript:alert(1)" }
  }, { slug: "middle", previous: { title: "Newer <b>", slug: "newer" }, next: { title: "Older", slug: "older" } });

  assert.match(html, /<a class="track-card" rel="prev" href="https:\/\/the-energy-hour\.com\/tracks\/newer\/">/);
  assert.match(html, /<strong>Newer &lt;b&gt;<\/strong>/);
  assert.match(html, /<a class="track-card" rel="next" href="https:\/\/the-energy-hour\.com\/tracks\/older\/">/);
  assert.match(html, /<a class="open-app" href="\/\?track=t%201">/);
  // The app link and the neighbours come right after the player.
  assert.ok(html.indexOf('class="open-app"') < html.indexOf("Listen on"));
  assert.match(html, /<h2>Listen on<\/h2>/);
  assert.match(html, /href="https:\/\/open\.spotify\.com\/track\/abc"/);
  assert.match(html, /href="https:\/\/soundcloud\.com\/x\/middle"/);
  assert.doesNotMatch(html, /javascript:/);
});

test("admin HTML includes track library and published-track editing controls", async () => {
  const html = await readFile(new URL("../public/admin.html", import.meta.url), "utf8");
  assert.match(html, /id="track-library"/);
  assert.match(html, /id="track-list"/);
  assert.match(html, /id="new-track"/);
  assert.match(html, /id="back-to-library"/);
  assert.match(html, /async function loadTracks/);
  assert.match(html, /async function openTrack/);
  assert.match(html, /id="delete-track"/);
  assert.match(html, /Skriv exakt/);
});

test("admin delete supports published tracks and removes playlist/media objects", async () => {
  const source = await readFile(new URL("../src/handler.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /publicerad och kan inte avbrytas här/);
  assert.match(source, /tracks\.filter\(\(entry\) => entry\.id !== trackId\)/);
  assert.match(source, /lyricsKey = lyricsLocation/);
  assert.ok(source.includes("tracks/${track.slug}/index.html"));
  assert.match(source, /cleanupErrors/);
});

test("securityHeaders pins CORS to the admin origin and locks down framing and indexing", () => {
  const headers = securityHeaders({ adminOrigin: "https://admin.example.com", s3Endpoint: "https://s3.fr-par.scw.cloud" });
  assert.equal(headers["Access-Control-Allow-Origin"], "https://admin.example.com");
  assert.equal(headers["X-Frame-Options"], "DENY");
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.match(headers["X-Robots-Tag"], /noindex/);
  assert.match(headers["Strict-Transport-Security"], /max-age=31536000/);
  const csp = headers["Content-Security-Policy"];
  assert.match(csp, /frame-ancestors 'none'/);
  // Presigned PUT uploads go straight to the S3 endpoint.
  assert.match(csp, /connect-src 'self' https:\/\/s3\.fr-par\.scw\.cloud/);
  assert.match(csp, /img-src [^;]*https:\/\/media\.the-energy-hour\.com/);
  assert.match(csp, /img-src [^;]*https:\/\/media\.trakks\.org/);
  assert.match(csp, /media-src [^;]*https:\/\/media\.trakks\.org/);
  // Unprocessed covers are previewed from the upload bucket via presigned GET.
  assert.match(csp, /img-src [^;]*https:\/\/s3\.fr-par\.scw\.cloud/);
  assert.doesNotMatch(csp, /media-src [^;]*s3\.fr-par/);
});

test("securityHeaders leaves img-src to the media origins without an S3 endpoint", () => {
  const csp = securityHeaders({ adminOrigin: "https://admin.example.com" })["Content-Security-Policy"];
  assert.match(csp, /img-src 'self' blob: data: https:\/\/media\.trakks\.org https:\/\/media\.the-energy-hour\.com;/);
});

test("coverPreviewKey only returns covers that are still raw uploads", () => {
  assert.equal(coverPreviewKey({ cover_object_key: "uploads/t1/u1.jpg" }), "uploads/t1/u1.jpg");
  assert.equal(coverPreviewKey({ cover_object_key: "funkma/t1-cover-abc.jpg" }), null);
  assert.equal(coverPreviewKey({ cover_object_key: "2078448168-cover-67283cf8.jpg" }), null);
  assert.equal(coverPreviewKey({ cover_object_key: null }), null);
  assert.equal(coverPreviewKey({}), null);
  assert.equal(coverPreviewKey(null), null);
});

test("loginThrottled trips at the failure limit", () => {
  assert.equal(loginThrottled(0), false);
  assert.equal(loginThrottled(LOGIN_FAILURE_LIMIT - 1), false);
  assert.equal(loginThrottled(LOGIN_FAILURE_LIMIT), true);
});

test("admin is installable: manifest, icons and the head tags that point to them", async () => {
  const html = await readFile(new URL("../public/admin.html", import.meta.url), "utf8");
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/);
  assert.match(html, /<link rel="apple-touch-icon" href="\/icons\/trakks-shards-180\.png"/);
  assert.match(html, /<meta name="apple-mobile-web-app-capable" content="yes">/);
  const manifest = JSON.parse(await readFile(new URL("../public/manifest.webmanifest", import.meta.url), "utf8"));
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/");
  assert.deepEqual(manifest.icons.map((icon) => icon.sizes).sort(), ["192x192", "512x512"]);
  for (const size of [32, 180, 192, 512]) {
    const png = await readFile(new URL(`../public/icons/trakks-shards-${size}.png`, import.meta.url));
    assert.equal(png.subarray(1, 4).toString(), "PNG");
    assert.equal(png.readUInt32BE(16), size, `trakks-shards-${size}.png is ${size} px wide`);
  }
});

test("track page embeds the track's YouTube video and describes it for search engines", async () => {
  const { trackPage } = await import("../src/track-page.js");
  const html = trackPage({
    title: "Tokyo",
    teaser: "Alone among millions.",
    audio: "",
    links: { youtube: "https://www.youtube.com/watch?v=u0vsSjT3Gw4" }
  }, { slug: "tokyo", more: [{ title: "All In", slug: "all-in" }] });
  assert.match(html, /<iframe src="https:\/\/www\.youtube-nocookie\.com\/embed\/u0vsSjT3Gw4" title="Tokyo" loading="lazy"/);
  assert.match(html, /<a href="https:\/\/www\.youtube\.com\/watch\?v=u0vsSjT3Gw4" rel="noopener">Watch on YouTube<\/a>/);
  const schema = JSON.parse(html.match(/<script id="music-schema" type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const video = schema["@graph"].find((node) => node["@type"] === "MusicRecording").video;
  assert.equal(video["@type"], "VideoObject");
  assert.equal(video.uploadDate, "2026-11-25T05:40:56-08:00");
  assert.equal(video.duration, "PT4M6S");
  assert.equal(video.embedUrl, "https://www.youtube-nocookie.com/embed/u0vsSjT3Gw4");
  assert.match(html, /<h2>More tracks<\/h2>[\s\S]*href="https:\/\/the-energy-hour\.com\/tracks\/all-in\/">All In</);

  // No YouTube link (or a broken one): no embed and no VideoObject.
  for (const links of [{}, { youtube: "javascript:alert(1)" }, { youtube: "https://example.com/watch?v=u0vsSjT3Gw4" }]) {
    const plain = trackPage({ title: "Plain", audio: "", links }, { slug: "plain" });
    assert.doesNotMatch(plain, /<iframe|VideoObject|Watch on YouTube/);
  }
});

test("language versions of a song link to each other with hreflang", async () => {
  const { trackPage } = await import("../src/track-page.js");
  const swedish = trackPage({ title: "Mamma", audio: "" }, { slug: "mamma" });
  assert.match(swedish, /<link rel="alternate" hreflang="sv" href="https:\/\/the-energy-hour\.com\/tracks\/mamma\/">/);
  assert.match(swedish, /<link rel="alternate" hreflang="en" href="https:\/\/the-energy-hour\.com\/tracks\/mama-english-version\/">/);
  assert.match(swedish, /<a href="https:\/\/the-energy-hour\.com\/tracks\/mama-english-version\/" hreflang="en">Also in English<\/a>/);
  const english = trackPage({ title: "Mama", audio: "" }, { slug: "mama-english-version" });
  assert.match(english, /hreflang="sv">Swedish version<\/a>/);
  assert.doesNotMatch(trackPage({ title: "Tokyo", audio: "" }, { slug: "tokyo" }), /hreflang/);
});

test("a track page counts listens only when the site build passes the counter", async () => {
  const { trackPage } = await import("../src/track-page.js");
  const track = { id: "42", title: "Song", audio: "https://media.trakks.org/a/42.m4a" };
  assert.doesNotMatch(trackPage(track, { slug: "song" }), /startListenSession/);
  const listeningScript = "function startListenSession(id) { calls.push(id); }\nfunction trackListening(audio) { calls.push(audio); }";
  const html = trackPage(track, { slug: "song", listeningScript });
  const script = html.match(/<script>(\(\(\) => \{\nfunction startListenSession.*?)<\/script>/s)[1];
  const calls = [];
  const audio = {};
  new Function("calls", "document", script)(calls, { querySelector: (selector) => selector === ".player audio" ? audio : null });
  assert.deepEqual(calls, ["42", audio]);
  assert.ok(html.indexOf("<audio") < html.indexOf(script), "the player exists when the script runs");
  assert.doesNotMatch(trackPage({ ...track, audio: "" }, { slug: "song", listeningScript }), /startListenSession/);
});
