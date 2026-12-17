import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import pg from "pg";
import {
  S3Client, CreateBucketCommand, DeleteBucketCommand, DeleteObjectsCommand,
  GetObjectCommand, ListObjectsV2Command, PutObjectCommand
} from "@aws-sdk/client-s3";
import { LOGIN_FAILURE_LIMIT } from "../src/service.js";
import { hashPassphrase } from "../src/passphrase.js";

const THE_ENERGY_HOUR = "6f1c3a52-0d1e-4d8a-9c55-2b7e4c1f9a01";
const THE_ENERGY_HOUR_WORKSPACE = "b1d0c6e2-4f3a-4c8e-9a71-5e2f0d3c7a10";

function oneSecondOfWav() {
  const wav = Buffer.alloc(44 + 16000);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  return wav;
}

test("database sign-in and workspace memberships scope the entire track workflow", async (t) => {
  const artistId = randomUUID();
  const workspaceId = randomUUID();
  const workspacePath = "/api/workspaces/" + workspaceId;
  const superadmin = { id: randomUUID(), role: "superadmin", email: "super-" + artistId + "@example.com" };
  const artistUser = { id: randomUUID(), role: "artist", email: "artist-" + artistId + "@example.com" };
  const users = [superadmin, artistUser];
  const passphrase = "integration-only-passphrase";
  const slug = "and132-" + artistId;
  const bucket = slug;
  const endpoint = "http://127.0.0.1:8791";
  const credentials = { accessKeyId: "local-storage", secretAccessKey: "local-storage-only" };
  const owner = new pg.Pool({
    connectionString: "postgresql://postgres:local-owner-password@127.0.0.1:5434/energy_hour"
  });
  const s3 = new S3Client({ region: "us-east-1", endpoint, forcePathStyle: true, credentials });
  Object.assign(process.env, {
    ADMIN_DATABASE_URL: "postgresql://energy_hour_app:apppw@127.0.0.1:5434/energy_hour",
    ADMIN_DATABASE_SSL: "off",
    ADMIN_SESSION_SECRET: "and132-local-test-session",
    ADMIN_LOCAL_DEV: "1",
    ADMIN_UPLOAD_BUCKET: bucket,
    ADMIN_MEDIA_BUCKET: bucket,
    ADMIN_MEDIA_PUBLIC_BASE_URL: endpoint + "/" + bucket,
    ADMIN_S3_ENDPOINT: endpoint,
    ADMIN_S3_REGION: "us-east-1",
    ADMIN_S3_ACCESS_KEY: credentials.accessKeyId,
    ADMIN_S3_SECRET_KEY: credentials.secretAccessKey,
    TEH_PLAYLIST_MODE: "prefixed",
    // Nothing listens here: an enabled artist's marker cannot be read.
    ADMIN_TRAKKS_ORIGIN: "http://127.0.0.1:9"
  });
  delete process.env.ADMIN_SITE_BUCKET;
  delete process.env.ADMIN_TEM_SECRET_KEY;

  const { handle } = await import("../src/handler.js");
  const trackIds = [];
  let createdArtistId;
  let emptyArtistId;
  const requestEvent = (httpMethod, path, artist, body, cookie) => {
    const headers = cookie ? { cookie } : {};
    if (artist) headers["X-Artist-Id"] = artist;
    return handle({ httpMethod, path, headers, body: JSON.stringify(body) });
  };
  async function request(httpMethod, path, { artist, body, status = 200, cookie = superadmin.cookie } = {}) {
    const response = await requestEvent(httpMethod, path, artist, body, cookie);
    assert.equal(response.statusCode, status, httpMethod + " " + path + ": " + response.body);
    return JSON.parse(response.body);
  }

  async function signIn(user) {
    const log = t.mock.method(console, "log", () => {});
    let challengeId, code;
    try {
      ({ challengeId } = await request("POST", "/api/login/start", {
        body: { email: user.email.toUpperCase(), passphrase }
      }));
      assert.equal(log.mock.callCount(), 1);
      code = log.mock.calls[0].arguments[0].match(/: (\d{6})$/)?.[1];
      assert.ok(code);
    } finally {
      log.mock.restore();
    }
    const wrongCode = code === "000000" ? "000001" : "000000";
    await request("POST", "/api/login/verify", { body: { challengeId, code: wrongCode }, status: 401 });
    const redeem = () => requestEvent("POST", "/api/login/verify", null, { challengeId, code }, null);
    const responses = await Promise.all([redeem(), redeem()]);
    assert.deepEqual(responses.map((response) => response.statusCode).sort(), [200, 401]);
    user.cookie = responses.find((response) => response.statusCode === 200).headers["Set-Cookie"].split(";")[0];
    const session = await request("GET", "/api/session", { cookie: user.cookie });
    assert.equal(session.role, user.role);
    assert.equal(session.email, user.email);
  }

  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  try {
    await owner.query("INSERT INTO energy_hour.workspace(id,name,artist_limit) VALUES($1,'AND-132 testutrymme',3)", [workspaceId]);
    await owner.query("INSERT INTO energy_hour.artist(id,slug,name,workspace_id) VALUES($1,$2,'AND-132 testartist',$3)",
      [artistId, slug, workspaceId]);
    for (const user of users) {
      const hash = await hashPassphrase(passphrase);
      await owner.query("INSERT INTO energy_hour.admin_user(id,email,passphrase_hash,role) VALUES($1,$2,$3,$4)",
        [user.id, user.email, hash, user.role]);
    }
    await owner.query("INSERT INTO energy_hour.workspace_member(workspace_id,user_id,role) VALUES($1,$2,'editor')",
      [workspaceId, artistUser.id]);
    await request("GET", "/api/workspaces", { status: 401, cookie: null });
    await signIn(superadmin);
    for (let attempt = 0; attempt < LOGIN_FAILURE_LIMIT; attempt++) {
      await request("POST", "/api/login/start", { body: { email: superadmin.email, passphrase: "incorrect" }, status: 401 });
    }
    await request("POST", "/api/login/start", { body: { email: superadmin.email, passphrase }, status: 429 });
    // The failure limit for the superadmin does not throttle this account.
    await signIn(artistUser);

    // A superadmin sees every workspace and acts as its owner; the editor
    // sees only their own workspace and its artists.
    const everyWorkspace = (await request("GET", "/api/workspaces")).workspaces;
    const listedTest = everyWorkspace.find(({ id }) => id === workspaceId);
    assert.deepEqual([listedTest.role, listedTest.superadmin, listedTest.artist_count, listedTest.slots_left], ["owner", true, 1, 2]);
    assert.ok(everyWorkspace.some(({ id }) => id === THE_ENERGY_HOUR_WORKSPACE));
    const artists = [
      ...(await request("GET", "/api/workspaces/" + THE_ENERGY_HOUR_WORKSPACE + "/artists")).artists,
      ...(await request("GET", workspacePath + "/artists")).artists
    ];
    const editorView = await request("GET", "/api/workspaces", { cookie: artistUser.cookie });
    assert.deepEqual(editorView.workspaces.map(({ id, role, superadmin }) => [id, role, superadmin]), [[workspaceId, "editor", false]]);
    const allowed = await request("GET", workspacePath + "/artists", { cookie: artistUser.cookie });
    assert.deepEqual(allowed.artists.map(({ id }) => id), [artistId]);
    assert.equal(allowed.workspace.role, "editor");
    await request("GET", "/api/workspaces/" + THE_ENERGY_HOUR_WORKSPACE + "/artists", { cookie: artistUser.cookie, status: 404 });
    await request("GET", workspacePath + "/members", { cookie: artistUser.cookie, status: 403 });
    const profile = {
      name: "En ny testartist", slug: "ny-" + artistId, subdomain: "pilot-" + artistId,
      tagline: "Testtagline", bio: "Första stycket.\n\nAndra stycket.",
      links: ["https://example.com/music"], accent_color: "#a1b2c3"
    };
    const artistsPath = workspacePath + "/artists";
    await request("POST", artistsPath, { body: profile, cookie: artistUser.cookie, status: 403 });
    await request("PUT", "/api/artists/" + artistId, { body: { ...profile, slug, build_enabled: true }, cookie: artistUser.cookie, status: 403 });
    await request("PUT", "/api/artists/" + THE_ENERGY_HOUR, { body: { ...profile, slug: "the-energy-hour" }, cookie: artistUser.cookie, status: 404 });
    await request("GET", "/api/artists/" + artistId, { cookie: artistUser.cookie, status: 403 });
    await request("POST", artistsPath, { body: profile, cookie: null, status: 401 });
    await request("POST", artistsPath, { body: { ...profile, links: ["javascript:alert(1)"] }, status: 400 });
    const { artist: created } = await request("POST", artistsPath, { body: profile, status: 201 });
    createdArtistId = created.id;
    assert.deepEqual(created, { id: createdArtistId, ...profile, build_enabled: false });
    const readTargets = (args) => {
      const result = execFileSync(process.execPath, args, {
        cwd: new URL("../../", import.meta.url),
        env: { ...process.env, ARTIST_PROFILE_DATABASE_URL: process.env.ADMIN_DATABASE_URL, ARTIST_BUILD_TARGETS_FILE: "" },
        encoding: "utf8"
      });
      return JSON.parse(result);
    };
    const pushTargets = () => readTargets(["scripts/select-artist-builds.js", "push"]).include.map(({ artist }) => artist);
    const onboardingTargets = () => readTargets(["admin/scripts/list-build-targets.js", "--onboarding"]).include;
    const policySlugs = () => readTargets(["admin/scripts/list-build-targets.js", "--bucket-policy-vars"]).media_policy_artist_slugs;
    const beforeOnboarding = onboardingTargets();
    const beforePolicy = policySlugs();
    assert.ok(!beforePolicy.includes("the-energy-hour"));
    assert.ok(!beforeOnboarding.some(({ artist }) => [profile.slug, "the-energy-hour"].includes(artist)));
    const beforeActivation = pushTargets();
    assert.ok(beforeActivation.includes("the-energy-hour"));
    assert.ok(!beforeActivation.includes(profile.slug));
    await request("POST", artistsPath, { body: { ...profile, slug: "another-" + artistId }, status: 409 });

    const profilePath = "/api/artists/" + createdArtistId;
    await request("PUT", profilePath, { body: { ...profile, slug: "different-" + artistId }, status: 409 });
    const edited = { ...profile, name: "Nytt artistnamn", subdomain: null, tagline: "Ny tagline", bio: "Ny biografi", links: [], accent_color: "#112233" };
    await request("PUT", profilePath, { body: { ...edited, build_enabled: "true" }, status: 400 });
    const enabled = { id: createdArtistId, ...edited, build_enabled: true };
    assert.deepEqual((await request("PUT", profilePath, { body: { ...edited, build_enabled: true } })).artist, enabled);
    assert.deepEqual((await request("GET", profilePath)).artist, enabled);
    assert.deepEqual(pushTargets().sort(), [...beforeActivation, profile.slug].sort());
    const onboarding = onboardingTargets();
    const target = onboarding.find(({ artist }) => artist === profile.slug);
    assert.deepEqual(target, {
      artist: profile.slug,
      profile: true,
      playlistKey: profile.slug + "/playlist.json",
      lyricsKeyPattern: profile.slug + "/lyrics/*",
      sitePath: "/" + profile.slug + "/",
      originPrefix: "published/" + profile.slug + "/"
    });
    assert.deepEqual(onboarding.filter(({ artist }) => artist !== profile.slug), beforeOnboarding);
    assert.deepEqual(onboardingTargets(), onboarding);
    assert.deepEqual(policySlugs(), [...beforePolicy, profile.slug].sort());
    await t.test("scheduled selection keeps The Energy Hour when an earlier artist has no playlist", async () => {
      const dir = await mkdtemp(join(tmpdir(), "artist-build-selection-"));
      const missingPlaylist = "/" + profile.slug + "/playlist.json";
      const requested = [];
      const server = createServer((req, res) => {
        requested.push(req.url);
        res.writeHead(req.url === "/the-energy-hour/playlist.json" ? 200 : 404).end("[]");
      });
      try {
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const snapshot = join(dir, "targets.json");
        const teh = { artist: "the-energy-hour", profile: false };
        await writeFile(snapshot, JSON.stringify({ include: [{ artist: profile.slug, profile: true }, teh] }));
        const { stdout, stderr } = await promisify(execFile)(process.execPath, ["scripts/select-artist-builds.js", "schedule", dir], {
          cwd: new URL("../../", import.meta.url),
          env: {
            ...process.env,
            ARTIST_PROFILE_DATABASE_URL: process.env.ADMIN_DATABASE_URL,
            ARTIST_BUILD_TARGETS_FILE: snapshot,
            PLAYLIST_DATA_BASE_URL: "http://127.0.0.1:" + server.address().port,
            TEH_PLAYLIST_MODE: "prefixed"
          }
        });
        assert.deepEqual(requested, [missingPlaylist, "/the-energy-hour/playlist.json"]);
        assert.deepEqual(JSON.parse(stdout), { include: [teh] });
        assert.ok(stderr.includes("Skipping scheduled build for " + profile.slug));
        assert.ok(stderr.includes(missingPlaylist + " -> HTTP 404"));
      } finally {
        server.close();
        await rm(dir, { recursive: true, force: true });
      }
    });
    // Older clients saving profile fields without the toggle preserve the activation.
    assert.deepEqual((await request("PUT", profilePath, { body: edited })).artist, enabled);
    const unchanged = await request("GET", "/api/artists/" + artistId);
    assert.equal(unchanged.artist.name, "AND-132 testartist");

    assert.ok(artists.some((artist) => artist.id === THE_ENERGY_HOUR));
    assert.ok(artists.some((artist) => artist.id === artistId && artist.site_url === null));
    await request("POST", "/api/tracks", { status: 400 });
    await request("GET", "/api/tracks", { artist: randomUUID(), status: 404 });

    for (const artist of [THE_ENERGY_HOUR, artistId]) {
      const { track } = await request("POST", "/api/tracks", { artist, status: 201 });
      trackIds.push(track.id);
      assert.equal(track.artist_id, artist);
      await request("PATCH", "/api/tracks/" + track.id, { artist, body: { title: slug } });
    }
    const [legacyId, trackId] = trackIds;
    const path = "/api/tracks/" + trackId;
    for (const [artist, id] of [[THE_ENERGY_HOUR, legacyId], [artistId, trackId]]) {
      const { tracks } = await request("GET", "/api/tracks", { artist });
      assert.ok(tracks.every((track) => track.artist_id === artist));
      assert.equal(tracks.find((track) => track.id === id).slug, slug);
    }
    const uploadBody = { kind: "audio", contentType: "audio/wav" };
    const own = { artist: artistId, cookie: artistUser.cookie };
    const artistTracks = await request("GET", "/api/tracks", own);
    assert.deepEqual(artistTracks.tracks.map(({ id }) => id), [trackId]);
    const upload = await request("POST", path + "/upload-url", { ...own, body: uploadBody });
    // The media job's limiter is on unless the upload switches it off.
    const optedOut = await request("POST", path + "/upload-url", { ...own, body: { ...uploadBody, limiter: false } });
    const { rows: limiterRows } = await owner.query(
      "SELECT id, limiter FROM energy_hour.track_upload WHERE id = ANY($1)", [[upload.uploadId, optedOut.uploadId]]);
    assert.equal(limiterRows.find((row) => row.id === upload.uploadId).limiter, true);
    assert.equal(limiterRows.find((row) => row.id === optedOut.uploadId).limiter, false);
    const mismatchedArtist = { artist: THE_ENERGY_HOUR, status: 404 };
    await request("PATCH", path, { ...mismatchedArtist, body: { title: "Wrong artist" } });
    await request("POST", path + "/upload-url", { ...mismatchedArtist, body: uploadBody });
    await request("GET", "/api/tracks", { ...mismatchedArtist, cookie: artistUser.cookie });
    await request("POST", "/api/tracks", { ...mismatchedArtist, cookie: artistUser.cookie });

    const otherPath = "/api/tracks/" + legacyId;
    // The correct artist header is unauthorized. Claiming the artist that
    // the account belongs to still fails the track ownership check.
    for (const artist of [THE_ENERGY_HOUR, artistId]) {
      const forbidden = { artist, cookie: artistUser.cookie, status: 404 };
      await request("PATCH", otherPath, { ...forbidden, body: { title: "Wrong artist" } });
      await request("POST", otherPath + "/upload-url", { ...forbidden, body: uploadBody });
      await request("POST", otherPath + "/uploaded", { ...forbidden, body: { uploadId: upload.uploadId } });
      await request("POST", otherPath + "/uploads/" + upload.uploadId + "/validate", forbidden);
      await request("POST", otherPath + "/submit", forbidden);
      await request("DELETE", otherPath, forbidden);
    }

    const put = await fetch(upload.url, {
      method: "PUT", headers: { "Content-Type": "audio/wav" }, body: oneSecondOfWav()
    });
    assert.equal(put.ok, true, await put.text());
    await request("POST", path + "/uploaded", { ...own, body: { uploadId: upload.uploadId } });
    await request("POST", path + "/uploads/" + upload.uploadId + "/validate", own);
    const publication = await request("POST", path + "/submit", own);
    assert.equal(publication.url, null);
    const playlistKey = slug + "/playlist.json";
    async function playlist() {
      const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: playlistKey }));
      return JSON.parse(await object.Body.transformToString());
    }
    assert.deepEqual((await playlist()).map(({ id, title }) => [id, title]), [[trackId, slug]]);

    // A published track can be renamed; it keeps the slug it went live with.
    const renamed = await request("PATCH", path, { ...own, body: { title: "Nytt namn " + artistId } });
    assert.deepEqual([renamed.track.title, renamed.track.slug], ["Nytt namn " + artistId, slug]);
    assert.deepEqual((await playlist()).map(({ title, slug }) => [title, slug]), [["Nytt namn " + artistId, slug]]);
    await request("PATCH", path, { ...own, body: { title: "Annat", slug: "annat-" + artistId }, status: 409 });
    await request("PATCH", path, { ...own, body: { title: slug } });

    await t.test("pictures for the scene are uploaded, ordered, focused and removed", async () => {
      const images = path + "/images";
      // Only the start of a PNG, which is where its size is.
      const png = (width, height) => {
        const bytes = Buffer.alloc(64);
        Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(bytes);
        bytes.writeUInt32BE(width, 16);
        bytes.writeUInt32BE(height, 20);
        return bytes;
      };
      const listed = async () => (await request("GET", "/api/tracks", own)).tracks.find(({ id }) => id === trackId).images;
      const published = async () => (await playlist()).find(({ id }) => id === trackId).images;
      const add = async (body, status = 200) => {
        const { id, url } = await request("POST", images, { ...own, body: { contentType: "image/png" }, status: 201 });
        assert.equal((await fetch(url, { method: "PUT", headers: { "Content-Type": "image/png" }, body })).ok, true);
        return { id, ...await request("POST", `${images}/${id}/validate`, { ...own, status }) };
      };
      assert.deepEqual(await listed(), []);
      await request("POST", images, { ...own, body: { contentType: "image/heic" }, status: 415 });
      assert.match((await add(png(640, 480), 422)).error, /minst 800/);
      await add(Buffer.from("not a picture"), 422);
      const [first, second] = [await add(png(1600, 900)), await add(png(900, 1600))];
      assert.deepEqual([first.image.state, first.image.x, first.image.y], ["validated", 50, 50]);
      assert.equal((await fetch(first.image.url)).ok, true, "shown from the upload until it is rendered");
      assert.deepEqual((await listed()).map(({ id }) => id), [first.id, second.id]);
      assert.equal(await published(), undefined, "not before media-job has rendered them");

      // As media-job leaves them.
      for (const { id } of [first, second]) {
        const key = `${slug}/${trackId}-scene-${id.slice(0, 8)}-1280-01234567.webp`;
        await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: "webp" }));
        await owner.query("UPDATE energy_hour.track_image SET state='ready', variants=$2 WHERE id=$1",
          [id, JSON.stringify([{ key, width: 1280, height: 720 }])]);
      }
      await request("PUT", images, { ...own, body: { order: [second.id, first.id] } });
      await request("PATCH", `${images}/${second.id}`, { ...own, body: { x: 20, y: 35 } });
      const urlOf = ({ id }) => `${endpoint}/${bucket}/${slug}/${trackId}-scene-${id.slice(0, 8)}-1280-01234567.webp`;
      assert.deepEqual(await published(), [
        { x: 20, y: 35, set: [{ url: urlOf(second), width: 1280, height: 720 }] },
        { x: 50, y: 50, set: [{ url: urlOf(first), width: 1280, height: 720 }] }
      ]);
      assert.deepEqual((await listed()).map(({ id, url }) => [id, url]), [[second.id, urlOf(second)], [first.id, urlOf(first)]]);

      for (const order of [[first.id], [first.id, first.id], [first.id, randomUUID()], null]) {
        await request("PUT", images, { ...own, body: { order }, status: 422 });
      }
      for (const focus of [{ x: -1, y: 5 }, { x: 5 }, { x: 5.5, y: 5 }]) {
        await request("PATCH", `${images}/${first.id}`, { ...own, body: focus, status: 422 });
      }
      // Another track's pictures cannot be reached through this one.
      const other = { artist: THE_ENERGY_HOUR };
      await request("PATCH", `/api/tracks/${legacyId}/images/${first.id}`, { ...other, body: { x: 1, y: 1 }, status: 404 });
      await request("DELETE", `/api/tracks/${legacyId}/images/${first.id}`, { ...other, status: 404 });
      await request("POST", `/api/tracks/${legacyId}/images`, { ...own, artist: THE_ENERGY_HOUR, body: { contentType: "image/png" }, status: 404 });

      for (let count = 2; count < 6; count += 1) await add(png(1600, 900));
      assert.match((await request("POST", images, { ...own, body: { contentType: "image/png" }, status: 409 })).error, /högst 6/);
      const files = async () => (await s3.send(new ListObjectsV2Command({ Bucket: bucket }))).Contents.map(({ Key }) => Key)
        .filter((key) => key.includes(first.id) || key.includes(`scene-${first.id.slice(0, 8)}`));
      assert.equal((await files()).length, 2);
      await request("DELETE", `${images}/${first.id}`, own);
      assert.deepEqual(await files(), [], "its files go with it");
      assert.deepEqual((await published()).map(({ set }) => set[0].url), [urlOf(second)]);
      await request("DELETE", `${images}/${first.id}`, { ...own, status: 404 });
      for (const { id } of await listed()) await request("DELETE", `${images}/${id}`, own);
      assert.equal(await published(), undefined);
    });

    await t.test("the lyrics' times are saved with the track, and approved for its lyrics only", async () => {
      const line = (text, at) => ({ text, at, unsure: false });
      const saved = async () => (await request("GET", "/api/tracks", own)).tracks.find(({ id }) => id === trackId).lyric_times;
      await request("PATCH", path, { ...own, body: { lyrics: "Ett\n\nTvå" } });
      const times = { audio: "a.m4a", approved: true, lines: [line("Ett", 1), line("Två", 2.5)] };
      await request("PATCH", path, { ...own, body: { lyricTimes: { ...times, lines: [line("Ett", 1)] } }, status: 409 });
      await request("PATCH", path, { ...own, body: { lyricTimes: { ...times, lines: [line("Ett", 3), line("Två", 2)] } }, status: 400 });
      assert.equal(await saved(), null);
      const { track } = await request("PATCH", path, { ...own, body: { lyricTimes: times } });
      assert.deepEqual(track.lyric_times, times);
      assert.deepEqual(await saved(), times);
      await request("PATCH", path, { ...own, body: { lyricTimes: { ...times, videoOffset: 3.5 } } });
      assert.deepEqual(await saved(), { ...times, videoOffset: 3.5 });
      await request("PATCH", path, { ...own, body: { lyricTimes: { ...times, videoOffset: 0 } } });
      assert.deepEqual(await saved(), times);
      // Approved times are published with the track, but only for its audio.
      const published = async () => (await playlist()).find(({ id }) => id === trackId).lyricTimes;
      const synced = async () => (await request("GET", "/api/tracks", own)).tracks.find(({ id }) => id === trackId).lyrics_synced;
      assert.equal(await synced(), false, "approved, but not in the app");
      assert.equal(await published(), undefined, "made for another audio file");
      await request("PATCH", path, { ...own, body: { lyricTimes: { ...times, audio: null } } });
      assert.deepEqual(await published(), [1, 2.5]);
      assert.equal(await synced(), true);
      await request("PATCH", path, { ...own, body: { lyricTimes: { ...times, audio: null, approved: false } } });
      assert.equal(await published(), undefined, "the approval was taken back");
      await request("PATCH", path, { ...own, body: { lyricTimes: times } });
      // A blank line is no change to what is sung; another word is.
      await request("PATCH", path, { ...own, body: { lyrics: "Ett\nTvå" } });
      assert.equal((await saved()).approved, true);
      await request("PATCH", path, { ...own, body: { lyrics: "Ett\nTre" } });
      assert.deepEqual(await saved(), { ...times, approved: false });
      // A line edited among the times: both are saved at once.
      const edited = { ...times, approved: false, lines: [line("Ett", 1), line("Ny", null), line("Tre", 2)] };
      const both = await request("PATCH", path, { ...own, body: { lyrics: "Ett\nNy\nTre", lyricTimes: edited } });
      assert.deepEqual([both.track.lyrics, both.track.lyric_times], ["Ett\nNy\nTre", edited]);
      await request("PATCH", path, { ...own, body: { lyrics: "", lyricTimes: null } });
      assert.equal(await saved(), null);
    });

    // A new audio file for a processed, published track keeps the live
    // audio until media-job has processed the new one: the track is only
    // queued again. A file that fails validation leaves the track as it is.
    const liveAudio = slug + "/" + trackId + "-live.m4a";
    await owner.query("UPDATE energy_hour.track SET status='published', audio_object_key=$1 WHERE id=$2", [liveAudio, trackId]);
    async function uploadAudio(body) {
      const replacement = await request("POST", path + "/upload-url", { ...own, body: uploadBody });
      const put = await fetch(replacement.url, { method: "PUT", headers: { "Content-Type": "audio/wav" }, body });
      assert.equal(put.ok, true, await put.text());
      await request("POST", path + "/uploaded", { ...own, body: { uploadId: replacement.uploadId } });
      return replacement.uploadId;
    }
    const broken = await uploadAudio(Buffer.from("not audio"));
    await request("POST", path + "/uploads/" + broken + "/validate", { ...own, status: 422 });
    const trackRow = async () => (await owner.query(
      "SELECT status, audio_object_key FROM energy_hour.track WHERE id=$1", [trackId])).rows[0];
    assert.deepEqual(await trackRow(), { status: "published", audio_object_key: liveAudio });
    const replacement = await uploadAudio(oneSecondOfWav());
    await request("POST", path + "/uploads/" + replacement + "/validate", own);
    assert.deepEqual(await trackRow(), { status: "uploaded", audio_object_key: liveAudio });

    // The jobs view shows the queued replacement, the refused file with its
    // reason and both validations, for the user's own artists only.
    const jobs = await request("GET", workspacePath + "/jobs", { cookie: artistUser.cookie });
    for (const list of [jobs.active, jobs.failures, jobs.events]) {
      assert.ok(list.every((job) => job.artist_id === artistId));
    }
    const queued = jobs.active.find((job) => job.track_id === trackId);
    assert.deepEqual([queued.status, queued.pending_kinds], ["uploaded", ["audio"]]);
    const refusedJob = jobs.failures.find((job) => job.track_id === trackId);
    assert.deepEqual([refusedJob.source, refusedJob.kind], ["upload", "audio"]);
    assert.ok(refusedJob.reason);
    const actions = jobs.events.filter((job) => job.track_id === trackId).map((job) => job.action);
    assert.ok(actions.includes("validate-upload") && actions.includes("validate-upload-failed"));
    await request("GET", workspacePath + "/jobs", { cookie: null, status: 401 });
    async function readObject(key) {
      const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      return object.Body.transformToString();
    }

    async function submitFirstTrack(selectedArtist, title, lyrics) {
      const { track } = await request("POST", "/api/tracks", { ...selectedArtist, status: 201 });
      trackIds.push(track.id);
      const trackPath = "/api/tracks/" + track.id;
      await request("PATCH", trackPath, { ...selectedArtist, body: { title, lyrics } });
      const upload = await request("POST", trackPath + "/upload-url", { ...selectedArtist, body: uploadBody });
      const put = await fetch(upload.url, {
        method: "PUT", headers: { "Content-Type": "audio/wav" }, body: oneSecondOfWav()
      });
      assert.equal(put.ok, true, await put.text());
      await request("POST", trackPath + "/uploaded", { ...selectedArtist, body: { uploadId: upload.uploadId } });
      await request("POST", trackPath + "/uploads/" + upload.uploadId + "/validate", selectedArtist);
      await request("POST", trackPath + "/submit", selectedArtist);
      return track.id;
    }

    await t.test("admin mirrors the prefixed playlist and keeps the new artist's playlist and lyrics separate", async () => {
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: "the-energy-hour/playlist.json", Body: "[]\n" }));
      const legacyTrack = await submitFirstTrack({ artist: THE_ENERGY_HOUR }, "Mirror " + artistId, "Legacy artist lyrics");
      const prefixed = await readObject("the-energy-hour/playlist.json");
      assert.equal(await readObject("playlist.json"), prefixed);
      assert.ok(JSON.parse(prefixed).some(({ id }) => id === legacyTrack));

      const lyrics = "First track lyrics";
      const id = await submitFirstTrack({ artist: createdArtistId }, "First track", lyrics);
      const lyricsKey = target.lyricsKeyPattern.replace("*", id + ".txt");
      const entries = JSON.parse(await readObject(target.playlistKey));
      assert.deepEqual(entries.map(({ id, title, lyrics }) => [id, title, lyrics]),
        [[id, "First track", endpoint + "/" + bucket + "/" + lyricsKey]]);
      assert.equal(await readObject(lyricsKey), lyrics);
      assert.deepEqual((await playlist()).map(({ id }) => id), [trackId]);
      assert.equal(await readObject("the-energy-hour/playlist.json"), prefixed);
      assert.equal(await readObject("playlist.json"), prefixed);
    });
    await t.test("a published track moves to another artist and back", async () => {
      const createdKey = target.playlistKey;
      const list = async (key) => JSON.parse(await readObject(key));
      const ids = async (key) => (await list(key)).map(({ id }) => id);
      const from = { artist: artistId };
      const movePath = path + "/move";
      const move = (artist, options) => request("POST", movePath, { artist, ...options });
      const rowOf = async () => (await owner.query(
        "SELECT artist_id, featured, lyrics_object_key FROM energy_hour.track WHERE id=$1", [trackId])).rows[0];
      const moves = async () => (await owner.query(
        "SELECT artist_id, slug FROM energy_hour.track_move WHERE track_id=$1", [trackId])).rows;
      const movedTargets = () => readTargets(["scripts/select-artist-builds.js", "push"]).include
        .find(({ artist }) => artist === slug)?.moved;
      const body = { artistId: createdArtistId };
      const audio = endpoint + "/" + bucket + "/" + slug + "/live.m4a";

      // Only an owner of both artists, and not while the track is processed.
      await request("GET", movePath, { ...own, status: 403 });
      await move(artistId, { body, cookie: artistUser.cookie, status: 403 });
      await owner.query("UPDATE energy_hour.workspace_member SET role='owner' WHERE user_id=$1", [artistUser.id]);
      await move(artistId, { body: { artistId: THE_ENERGY_HOUR }, cookie: artistUser.cookie, status: 404 });
      await owner.query("UPDATE energy_hour.workspace_member SET role='editor' WHERE user_id=$1", [artistUser.id]);
      await move(artistId, { body: { artistId }, status: 400 });
      assert.match((await move(artistId, { body, status: 409 })).error, /bearbetas/);

      await request("PATCH", path, { ...from, body: { title: slug, lyrics: "Moved lyrics", featured: true, release: { date: "2025-05-05" } } });
      await owner.query("UPDATE energy_hour.track SET status='published' WHERE id=$1", [trackId]);
      const [before] = await list(playlistKey);
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: playlistKey, Body: JSON.stringify([{ ...before, audio, duration: 12 }]) }));
      const [first] = await list(createdKey);
      const older = { ...first, id: "older", slug: "older", release: { date: "2024-01-01" } };
      const newer = { ...first, release: { date: "2026-01-01" } };
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: createdKey, Body: JSON.stringify([newer, older]) }));

      // media-job holding the track's lock also counts as processing.
      const job = await owner.connect();
      try {
        await job.query("SELECT pg_advisory_lock(hashtext($1))", [trackId]);
        assert.match((await move(artistId, { body, status: 409 })).error, /bearbetas/);
      } finally {
        await job.query("SELECT pg_advisory_unlock(hashtext($1))", [trackId]);
        job.release();
      }

      // An address that is taken at the new artist stops the move.
      const { rows: [{ id: firstId }] } = await owner.query("SELECT id FROM energy_hour.track WHERE artist_id=$1", [createdArtistId]);
      await owner.query("UPDATE energy_hour.track SET slug=$1 WHERE id=$2", [slug, firstId]);
      const preview = async () => (await request("GET", movePath, from)).targets.find(({ id }) => id === createdArtistId);
      assert.equal((await preview()).taken_by, "First track");
      assert.match((await move(artistId, { body, status: 409 })).error, /redan en låt/);
      await owner.query("UPDATE energy_hour.track SET slug='first-track' WHERE id=$1", [firstId]);
      assert.deepEqual(await preview(), {
        id: createdArtistId, name: edited.name, url: "http://127.0.0.1:9/" + profile.slug + "/tracks/" + slug + "/",
        built: true, dated: true, taken_by: null
      });
      assert.equal((await rowOf()).artist_id, artistId);

      // A failed write leaves everything as it was.
      const put = S3Client.prototype.send;
      const failing = t.mock.method(S3Client.prototype, "send", function send(command) {
        if (command.input.Key === playlistKey && command instanceof PutObjectCommand && !failing.failed) {
          failing.failed = true;
          return Promise.reject(new Error("storage is down"));
        }
        return put.call(this, command);
      });
      const errors = t.mock.method(console, "error", () => {});
      try {
        await move(artistId, { body, status: 502 });
      } finally {
        failing.mock.restore();
        errors.mock.restore();
      }
      assert.equal((await rowOf()).artist_id, artistId);
      assert.deepEqual(await ids(playlistKey), [trackId]);
      assert.deepEqual(await ids(createdKey), [firstId, "older"]);
      assert.deepEqual(await moves(), []);

      // Its release date places it; media, texts and id are unchanged.
      await move(artistId, { body });
      assert.deepEqual(await ids(playlistKey), []);
      assert.deepEqual(await ids(createdKey), [firstId, trackId, "older"]);
      const movedKey = profile.slug + "/lyrics/" + trackId + ".txt";
      const moved = (await list(createdKey))[1];
      assert.deepEqual([moved.audio, moved.duration, moved.slug, moved.featured, moved.lyrics],
        [audio, 12, slug, false, endpoint + "/" + bucket + "/" + movedKey]);
      assert.equal(await readObject(movedKey), "Moved lyrics");
      assert.deepEqual(await rowOf(), { artist_id: createdArtistId, featured: false, lyrics_object_key: movedKey });
      assert.deepEqual(await moves(), [{ artist_id: artistId, slug }]);
      await request("PATCH", path, { ...from, body: { teaser: "x" }, status: 404 });
      await request("PATCH", path, { artist: createdArtistId, body: { title: slug, teaser: "Edited after the move" } });
      assert.equal((await list(createdKey))[1].teaser, "Edited after the move");

      // The old artist's build learns where the track went.
      await owner.query("UPDATE energy_hour.artist SET build_enabled=true WHERE id=$1", [artistId]);
      const site = "https://trakks.org/" + profile.slug + "/";
      assert.deepEqual(movedTargets(), [{ id: trackId, slug, page: site + "tracks/" + slug + "/", player: site + "?track=" + trackId }]);

      // Moving back removes the forwarding at the address it returns to.
      await move(createdArtistId, { body: { artistId } });
      assert.deepEqual(await ids(playlistKey), [trackId]);
      assert.deepEqual(await ids(createdKey), [firstId, "older"]);
      assert.deepEqual(await moves(), [{ artist_id: createdArtistId, slug }]);
      assert.equal(movedTargets(), undefined);
      await owner.query("UPDATE energy_hour.artist SET build_enabled=false WHERE id=$1", [artistId]);
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: createdKey, Body: JSON.stringify([first]) }));
    });

    await t.test("a remix points at its original, one way", async () => {
      const { rows: [{ id: originalId, title: originalTitle }] } = await owner.query(
        "SELECT id, title FROM energy_hour.track WHERE artist_id=$1", [createdArtistId]);
      const remix = { artist: artistId };
      const original = { artist: createdArtistId };
      const path = "/api/tracks/" + trackId;
      const originalPath = "/api/tracks/" + originalId;
      const search = async (trackPath, artist, q) => {
        const response = await handle({
          httpMethod: "GET", path: trackPath + "/originals", queryStringParameters: { q },
          headers: { cookie: superadmin.cookie, "X-Artist-Id": artist }
        });
        assert.equal(response.statusCode, 200, response.body);
        return JSON.parse(response.body).tracks.map(({ id }) => id);
      };
      const link = async (id) => (await owner.query("SELECT remix_of_id FROM energy_hour.track WHERE id=$1", [id])).rows[0].remix_of_id;

      // Found by its title, whatever the artist; never the track itself.
      assert.ok((await search(path, artistId, originalTitle.toUpperCase())).includes(originalId));
      assert.ok(!(await search(path, artistId, slug)).includes(trackId));
      assert.deepEqual(await search(path, artistId, " "), []);
      assert.deepEqual(await search(path, artistId, "%"), []);

      // Only a remix has an original, and never itself or an unknown track.
      await request("PATCH", path, { ...remix, body: { release: { type: "Single" } } });
      await request("PATCH", path, { ...remix, body: { remixOf: originalId }, status: 409 });
      await request("PATCH", path, { ...remix, body: { release: { type: "Remix" } } });
      await request("PATCH", path, { ...remix, body: { remixOf: trackId }, status: 409 });
      await request("PATCH", path, { ...remix, body: { remixOf: "unknown" }, status: 409 });
      await request("PATCH", path, { ...remix, body: { remixOf: originalId } });
      assert.equal(await link(trackId), originalId);
      assert.equal(await link(originalId), null);
      const entry = async () => JSON.parse(await readObject(playlistKey)).find(({ id }) => id === trackId);
      assert.equal((await entry()).remixOf, originalId);
      const listed = (await request("GET", "/api/tracks", remix)).tracks.find(({ id }) => id === trackId);
      assert.equal(listed.remix_of.id, originalId);
      assert.equal(listed.remix_of.title, originalTitle);

      // Two tracks cannot be remixes of each other.
      assert.ok(!(await search(originalPath, createdArtistId, slug)).includes(trackId));
      await request("PATCH", originalPath, { ...original, body: { release: { type: "Remix" } } });
      await request("PATCH", originalPath, { ...original, body: { remixOf: trackId }, status: 409 });
      await request("PATCH", originalPath, { ...original, body: { release: {} } });

      // Other edits keep the link; another release type drops it.
      await request("PATCH", path, { ...remix, body: { teaser: "Still a remix", release: { type: "Remix", label: "x" } } });
      assert.equal(await link(trackId), originalId);
      await request("PATCH", path, { ...remix, body: { release: { type: "EP" } } });
      assert.equal(await link(trackId), null);
      assert.equal("remixOf" in (await entry()), false);

      // Versions are equals: each can be found from, and point at, the other.
      await request("PATCH", path, { ...remix, body: { release: { type: "Version" } } });
      await request("PATCH", path, { ...remix, body: { remixOf: originalId } });
      assert.equal((await entry()).remixOf, originalId);
      assert.equal((await entry()).release.type, "Version");
      await request("PATCH", originalPath, { ...original, body: { release: { type: "Version" } } });
      assert.ok((await search(originalPath, createdArtistId, slug)).includes(trackId));
      await request("PATCH", originalPath, { ...original, body: { remixOf: trackId } });
      assert.equal(await link(originalId), trackId);
      assert.ok(!(await search(path, artistId, slug)).includes(trackId));

      // A version that becomes a remix starts without a link, and cannot be
      // a remix of its own version.
      await request("PATCH", path, { ...remix, body: { release: { type: "Remix" } } });
      assert.equal(await link(trackId), null);
      await request("PATCH", path, { ...remix, body: { remixOf: originalId }, status: 409 });
      await request("PATCH", originalPath, { ...original, body: { release: {} } });
      assert.equal(await link(originalId), null);

      // Deleting an original leaves the remix in place without a link.
      const temporary = randomUUID();
      await owner.query(
        "INSERT INTO energy_hour.track(id,title,slug,status,artist_id) VALUES($1,$1,$1,'draft',$2)", [temporary, createdArtistId]);
      await owner.query("UPDATE energy_hour.track SET remix_of_id=$2 WHERE id=$1", [trackId, temporary]);
      await owner.query("DELETE FROM energy_hour.track WHERE id=$1", [temporary]);
      assert.equal(await link(trackId), null);
      await request("PATCH", path, { ...remix, body: { release: {} } });
    });
    await request("PUT", profilePath, { body: { ...edited, build_enabled: false } });

    // Publishing an artist from the artist list turns its build on, once
    // it has a published track, and only for an owner (here a superadmin).
    const listedArtist = async (id) => (await request("GET", artistsPath)).artists.find((artist) => artist.id === id);
    const saved = await listedArtist(createdArtistId);
    assert.equal(saved.publication, "saved");
    assert.equal(saved.published_count, 1);
    assert.equal(saved.trakks_url, "http://127.0.0.1:9/" + edited.slug + "/");
    await request("POST", profilePath + "/publish", { cookie: artistUser.cookie, status: 403 });
    const { artist: empty } = await request("POST", artistsPath, {
      body: { name: "Tom artist", slug: "tom-" + artistId }, status: 201
    });
    emptyArtistId = empty.id;
    // The workspace's three places are taken, by saved artists too.
    const full = await request("POST", artistsPath, { body: { name: "En för mycket", slug: "extra-" + artistId }, status: 409 });
    assert.match(full.error, /Alla 3 artistplatser/);
    const refused = await request("POST", "/api/artists/" + emptyArtistId + "/publish", { status: 409 });
    assert.match(refused.error, /minst en låt/);
    await request("POST", profilePath + "/publish");
    assert.equal((await listedArtist(createdArtistId)).publication, "unknown");
    const { rows: audit } = await owner.query(
      "SELECT action FROM energy_hour.admin_audit WHERE artist_id=$1 AND action <> 'move-track'", [createdArtistId]
    );
    assert.deepEqual(audit.map(({ action }) => action), ["publish-artist"]);
    await request("PUT", profilePath, { body: { ...edited, build_enabled: false } });

    // Only an unpublished artist without tracks can be deleted, and only by
    // a superadmin.
    await request("DELETE", "/api/artists/" + emptyArtistId, { cookie: artistUser.cookie, status: 403 });
    assert.match((await request("DELETE", profilePath, { status: 409 })).error, /låt först/);
    assert.match((await request("DELETE", "/api/artists/" + THE_ENERGY_HOUR, { status: 409 })).error, /kan inte tas bort/);
    await request("DELETE", "/api/artists/" + emptyArtistId);
    assert.equal(await listedArtist(emptyArtistId), undefined);
    await request("DELETE", "/api/artists/" + emptyArtistId, { status: 404 });
    assert.deepEqual(pushTargets(), beforeActivation);
    assert.deepEqual(onboardingTargets(), beforeOnboarding);
    assert.deepEqual(policySlugs(), beforePolicy);
    assert.deepEqual((await request("DELETE", path, own)).cleanupErrors, []);
    assert.deepEqual(await playlist(), []);
    const legacy = await request("GET", "/api/tracks", { artist: THE_ENERGY_HOUR });
    assert.equal(legacy.tracks.find((track) => track.id === legacyId).title, slug);
    await owner.query("DELETE FROM energy_hour.workspace_member WHERE user_id=$1 AND workspace_id=$2", [artistUser.id, workspaceId]);
    await request("GET", "/api/tracks", { ...own, status: 404 });
    assert.deepEqual((await request("GET", "/api/workspaces", { cookie: artistUser.cookie })).workspaces, []);
    await request("GET", artistsPath, { cookie: artistUser.cookie, status: 404 });
  } finally {
    const emailHashes = users.map(({ email }) => createHash("sha256").update(email).digest("hex"));
    await owner.query("DELETE FROM energy_hour.admin_audit WHERE track_id=ANY($1) OR login_email_hash=ANY($2)",
      [trackIds, emailHashes]);
    await owner.query("DELETE FROM energy_hour.admin_user WHERE id=ANY($1)", [users.map(({ id }) => id)]);
    await owner.query("DELETE FROM energy_hour.track WHERE id = ANY($1)", [trackIds]);
    await owner.query("DELETE FROM energy_hour.admin_audit WHERE artist_id=ANY($1)", [[createdArtistId, emptyArtistId].filter(Boolean)]);
    await owner.query("DELETE FROM energy_hour.artist WHERE id=ANY($1)", [[artistId, createdArtistId, emptyArtistId].filter(Boolean)]);
    await owner.query("DELETE FROM energy_hour.workspace WHERE id=$1", [workspaceId]);
    await owner.end();
    const { Contents = [] } = await s3.send(new ListObjectsV2Command({ Bucket: bucket }));
    if (Contents.length) {
      await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: Contents.map(({ Key }) => ({ Key })) } }));
    }
    await s3.send(new DeleteBucketCommand({ Bucket: bucket }));
    s3.destroy();
  }
});
