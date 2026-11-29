# Handover: media and playlist per artist (AND-131)

Status: stages 1 and 2 verified locally. Production rollout pending. Date: 2026-11-29. The initial handover covered commit `232c8b1` on `main`. The local implementation and verification below are in the working tree.
Linear: [AND-131](https://linear.app/ungap-ab/issue/AND-131), project [Trakks – flera artister](https://linear.app/ungap-ab/project/trakks-flera-artister-fbb3d22dbec0).

This is the third and last step of phase 1 (The Energy Hour becomes artist number one, with no visible change). After it, admin (AND-132) and the per-artist build (AND-133) can start.

## Background: where the platform is going

- The platform behind the-energy-hour.com becomes **Trakks**: hand-picked hobby musicians get their own site at `<artist>.trakks.org` (FUNKMA and Hjalmar first), with the same app, admin and SEO. `trakks.org` is registered at Scaleway, with DNS at Scaleway and no records yet.
- **the-energy-hour.com stays exactly as it is.** It is an artist with its own domain on the same platform. Its URLs, canonical URLs, JSON-LD `@id`s, sitemap and llms.txt must not change, because it is indexed by Google and AI services. Every step so far was checked against a build of the previous site.
- Anders runs every artist himself for now (no self sign-up). Collaborations are published twice, so each track belongs to exactly one artist.

## Done so far

| Step | Commit | What |
|---|---|---|
| AND-129 (in progress) | `c675963` | Everything about The Energy Hour lives in `artists/the-energy-hour/artist.json`; `ARTIST=<slug>` picks it (default `the-energy-hour`). `scripts/site-content.js` exposes it as `ARTIST`. The home page `<head>` is a generated block (`ARTIST_HEAD`). The app reads the media origin from `link[data-media-base]`, the artist name from `meta[name=apple-mobile-web-app-title]` and the accent from `--accent`. Left: icons, favicon and Open Graph image still live in `public/images/`. |
| AND-130 (done) | `232c8b1` | Migration `admin/migrations/007_artists.sql`: table `energy_hour.artist`; The Energy Hour has id `6f1c3a52-0d1e-4d8a-9c55-2b7e4c1f9a01` and slug `the-energy-hour`. `track.artist_id` is NOT NULL and **defaults to The Energy Hour** during the transition. Slug is unique per artist (`track_artist_slug_key`). Applied in production. |

## The task

Give every artist its own place for the playlist, lyrics and new media files, without moving or breaking anything The Energy Hour has published.

### Where things are today

Everything is in the root of one media bucket (`scaleway_object_bucket.media`, served as `https://media.the-energy-hour.com` through an Edge Services pipeline, `deploy/infra/media.tf`):

| What | Key | Written by | Read by |
|---|---|---|---|
| Playlist | `playlist.json` | admin `publishTrackEntry` (`admin/src/handler.js` ~l.455) and media-job `publishReadyTracks` (`media-job/src/handler.js` ~l.365) | app `loadPlaylist` (`src/app.js` ~l.809: `${MEDIA_BASE}/playlist.json`), build `scripts/fetch-playlist-data.js` (from `ARTIST.playlistDataUrl`, the bucket's S3 URL, to avoid the CDN cache), admin `listTracks` (playlist position), the deploy site-check (`--fingerprint`) |
| Lyrics | `lyrics/<slug>.txt` | admin `publishTrackEntry`, media-job `publishReadyTracks` (~l.399); URL built in `media-job/src/service.js` `buildPlaylistEntry` (`lyrics: mediaUrl(\`lyrics/${row.slug}.txt\`)`) | app (Discover), build (`fetch-playlist-data.js` keeps only URLs whose path **starts with `/lyrics/`**) |
| Audio, cover, thumbnail, energy | `<trackId>-<hash8>.m4a`, `<trackId>-cover-<hash8>.jpg`, `-thumbnail-`, `-energy-<hash8>.json` (`buildMediaObjectKey`, media-job `handler.js` ~l.157–188) | media-job | app, track pages (absolute URLs in the playlist) |
| Deleted with a track | `lyrics/<slug>.txt`, `tracks/<slug>/index.html`, media keys | admin `deleteTrack` (~l.397–415) | |

Both writers of `playlist.json` take the same Postgres advisory lock, `PLAYLIST_LOCK_KEY = 1000000000000` (admin `handler.js` l.21, media-job `handler.js` l.24), around a read-modify-write.

### Two-stage rollout

#### Stage 1 — Isolate artists while The Energy Hour stays on the root playlist

- Join tracks to `energy_hour.artist` in both handlers. Scope playlist reads, publication, updates and deletion to the track's artist. Group ready tracks by artist in the media-job, and carry the artist slug through processing and backfills.
- Use `<artistSlug>/playlist.json`, `<artistSlug>/lyrics/<trackId>.txt` and artist-prefixed media keys for other artists. Preserve The Energy Hour's existing object URLs. Newly processed media can use the artist prefix once readers and schemas accept it. Keep the legacy naming rule for The Energy Hour until both writers and the build are ready for its lyrics cutover in stage 2.
- The Energy Hour's canonical playlist object is still `playlist.json` in the media bucket. Keep its existing advisory lock (`1000000000000`) across both writers, including admin deletion. For other artists, use the same two-argument Postgres advisory lock in both writers, with a reserved playlist namespace and a deterministic key derived from the artist ID. The two-argument key space is separate from the existing single-argument per-track locks.
- Prepare playlist-path configuration for the app, build and fingerprint check, and accept legacy and artist-prefixed URLs in both schema copies. The build must preserve each lyrics URL's path and accept only the configured artist's lyrics prefix, plus the legacy path for The Energy Hour. Keep the generated site copy at `/playlist.json` for stats.
- Track IDs already identify DB rows and playlist entries. Public lyrics are stored under slug-based keys, which admin reconstructs on delete. Use the resolved lyrics object key for deletion as described below. Scope generated track-page deletion to its artist's site storage. See AND-133 for per-artist site deployment.

Stage 1 was verified locally against PostgreSQL and S3-compatible storage. Two artists with the same track slug kept separate playlists and lyrics, and deleting the second artist's track left The Energy Hour's playlist and lyrics intact. Its existing lyrics URL survived both an admin edit and a media-job refresh. A held advisory lock showed both writers queued on the same key. Both changes survived release of the lock, with the new entry first and existing entries in order.

The build comparison used baseline `44aa300` and the stage 1 working tree with the same checked-in playlist and lyrics fixture. All 66 HTML files retained the same URLs, canonical links and JSON-LD. The only changed build file was `playlist.schema.json`, which added artist-prefix support.

#### Stage 2 — Switch The Energy Hour to its prefixed playlist

- Deploy compatible readers and both compatible writers before cutover. The media-job is deployed separately. Confirm old writer instances have drained before changing which object is authoritative or changing the lock used for The Energy Hour.
- Seed `the-energy-hour/playlist.json` from the root under the existing lock. During dual writing, keep the root authoritative for every read-modify-write and write it first. Mirror its full contents to the prefix under the same lock. If mirroring fails, report the failure and retry from a fresh read of the authoritative copy under the lock. Verify parity before switching readers. An advisory lock serializes writers but cannot make two object writes atomic.
- Coordinate the authority switch across both writers while keeping the existing lock. Once both writers use the prefix as authority, switch the app, build, admin and fingerprint check to the prefixed playlist. Keep the root mirrored for old app versions until the compatibility window is over, then retire writes in a later change. Keep serving the site-local `/playlist.json` for stats.
- Enable ID-based lyrics keys for The Energy Hour once both writers and the build support them. Keep existing media URLs in playlist entries. Change The Energy Hour to the shared per-artist lock scheme only once every writer that may run uses the same key.

The local cutover uses `TEH_PLAYLIST_MODE` for both writers and the build. The default `root` preserves stage 1 behavior. In `mirror` mode, run media-job to seed the prefix from the root and verify both objects are identical. Once both writers have stopped, restart them with `TEH_PLAYLIST_MODE=prefixed` and use that same mode for the build and fingerprint. The generated head points the app at `the-energy-hour/playlist.json`. The build still emits `dist/playlist.json` for stats. In either mirroring mode, media-job checks and repairs the mirror on every run, even with no ready tracks.

A local isolated-bucket run verified seeding, repair in both directions, admin and media-job writes after switching authority, deletion, and ID-based keys for first-time lyrics after cutover. An edited legacy text retained its exact URL. The prefixed build read the fixture from the new path and matched all 66 HTML files from the baseline on site URLs, canonical links and JSON-LD. The generated home page's playlist path and JS bundle changed as expected. The existing lock stays in place for this cutover. Retiring the root mirror and switching The Energy Hour's lock remain separate follow-up work.

In a concurrent test after the authority switch, media-job was paused during the prefixed playlist PUT while holding the advisory lock. Postgres showed admin waiting for the same lock. After release, both edits survived, the new track was first, existing entries retained their order, and the edited track kept its legacy lyrics URL.

A separate local test injected a failure on the root PUT after the authoritative PUT succeeded, first from admin and then from media-job. The prefix retained the new version while the root remained stale. The next media-job run repaired the root byte for byte from the prefix. After the admin failure, this worked with no ready tracks. After the media-job failure, the next run also completed the pending publish without duplicating its entry. These were local probes against Postgres and isolated S3-compatible storage.

### Lyrics object keys

- Choose the key per track when its lyrics are first published. After that artist's cutover, first-time lyrics use `<artistSlug>/lyrics/<trackId>.txt`. This also applies to an already published track that gets its first lyrics after cutover.
- Preserve the exact published URL for existing lyrics. Both admin and media-job update the same object on edits and republication, including legacy `lyrics/<slug>.txt` objects.
- Persist the actual lyrics object key in nullable `energy_hour.track.lyrics_object_key`, alongside the other media keys. Existing rows can acquire their key when first resolved.
- Share the key resolution rule across both writers and deletion. For older rows without a stored key, resolve it from the existing playlist entry for that track ID after validating the media origin and permitted path. Scope the legacy slug-based fallback to The Energy Hour and to tracks with known legacy lyrics. Keep the key selection consistent across overlapping writes.
- Use the playlist entry's `lyrics` URL to locate the text in the build. Check for any slug-based filename lookup in generated track pages before enabling ID-based writes.

A read-only check of The Energy Hour's published media playlist found 64 tracks and no shared non-empty lyrics URLs. The five shared URLs in the checked-in legacy playlist are historical.

### Pitfalls found while reading the code

- **The playlist JSON schema rejects prefixed keys.** `public/playlist.schema.json` and its copy `media-job/src/playlist-schema.json` have patterns like `^https://media\.the-energy-hour\.com/[0-9A-Za-z_-]+-cover-[0-9a-f]{8}\.(jpg|png|webp)$`: no `/` is allowed after the host. Allow an optional `[a-z0-9-]+/` segment, and the same for `lyrics` (`.../lyrics/.+\.txt`). `media-job/src/playlist-validation.js` rewrites the media base for local runs (`PRODUCTION_MEDIA_BASE`); keep that working.
- **`fetch-playlist-data.js` drops lyrics URLs whose path does not start with `/lyrics/`** (l.~52) and writes them to `public/<path>`. A prefixed path breaks this silently: the build then has no lyrics on the track pages.
- **Stats validates track ids against `https://the-energy-hour.com/playlist.json`** (`STATS_PLAYLIST_URL`, `deploy/infra/stats.tf` l.109, `stats/src/service.js` ~l.152), which is the copy in the site build (`public/playlist.json` → `dist/`). Keep serving it there, or point stats elsewhere (stats per artist is AND-133).
- **Admin's CSP** has `connect-src 'self'` plus the S3 endpoint, so the admin page cannot fetch the media domain. Do playlist reads on the server (as `listTracks` already does).
- **Two writers, one file:** admin writes the entry at Publicera; media-job updates it in place after processing (a `Map.set` on an existing id keeps its position; a new id goes first, see commit `1d29c70`). Keep that ordering rule per artist.

## How to test

- **Local stack:** `docker compose -f admin/compose.local.yaml up -d --wait` (Postgres on 5434, S3-compatible store on 8791), then `admin/scripts/migrate-local.sh`.
- **Admin, local:** `npm --prefix admin run serve` listens on the hard-coded port 4174. Another session may already run it (it then serves old code, because admin.html and the handler are read at start). To run a second one, use `.claude/launch.json`'s `admin-local` (port 4175, via a `--import` preload that overrides the port). Local sign-in: `admin@example.com` / `local-dev-passphrase`; the code is printed in the server log. Restart the server after changing `admin/public/admin.html`.
- **Tests:** `npm test` and `npm run test:integration` in `admin/` and `media-job/` (the integration tests need the local stack). CI runs the same (`.github/workflows/deploy.yml`, job `media-job-test` starts the stack).
- **Build comparison:** keep proving that the-energy-hour.com is unchanged. Capture one playlist and its referenced lyrics as a fixture and build both revisions from that same input. Copy the baseline `dist/` aside and compare with `diff -rq` (expect the playlist schema change, asset hashes and deliberate head changes). `npm run build` rewrites the tracked `index.html` (generated blocks from live data): run `git checkout -- index.html` afterwards, or keep only deliberate changes to the `ARTIST_HEAD` block.

## Production rollout

1. **Prepare production configuration before enabling mirroring.** The local Terraform changes give admin scoped writes to `the-energy-hour/playlist.json` and `the-energy-hour/lyrics/*`, and explicit delete access to both legacy and prefixed lyrics. Apply and verify those permissions before enabling `mirror`. The media-job policy already grants reads and writes across the media bucket. Terraform's `teh_playlist_mode` sets `TEH_PLAYLIST_MODE` for both writers and defaults to `root`. The GitHub Actions repository variable `TEH_PLAYLIST_MODE` controls both reader steps (scheduled fingerprint and site build), also defaulting to `root` when unset. Keep both settings at `root` for the first production release. Add equivalent scoped permissions before enabling admin publishing for any additional artist.
2. **Deploy compatible code in root mode.** A push to `main` runs tests, applies migration `008_lyrics_object_key.sql` before deploying admin, then builds the site. Verify admin is serving the new release and the site still uses the root playlist. After the migration succeeds, Anders builds and pushes the media-job image separately with `media-job/scripts/build-and-push.sh` and his registry credentials. Confirm a scheduled run uses the new image and completes in root mode before moving on. Keep new-artist publishing disabled until its access is ready.
3. **Seed and verify the prefix while the root is authoritative.** Set Terraform's `teh_playlist_mode` to `mirror` for both writers. Keep the site build and fingerprint on root. Let media-job seed the prefix under the existing lock. Compare the two bucket objects directly, bypassing the CDN, and check that both contain the same playlist bytes and legacy URLs. Check that the prefixed object is also readable at the public media URL. Both writers must be confirmed on the compatible release before cutover.
4. **Switch authority with a short write pause.** Stop admin mutations and pause the media-job schedule and manual starts. Wait for in-flight requests and job runs to drain. Check parity again, then configure both writers to `prefixed` while writes are paused. Keep the same advisory lock. Resume writes only after confirming both runtimes use that mode. Verify that a publication or edit writes the prefix first and updates the root mirror. Keep the root available for clients running the earlier app.
5. **Switch site consumers together.** Set the GitHub Actions repository variable `TEH_PLAYLIST_MODE` to `prefixed` for both reader steps, then trigger an explicit release build. Identical playlist contents can produce the same fingerprint, so the scheduled refresh alone may never publish the new app configuration. Check the generated page points the app at the prefixed media URL, `the-energy-hour.com/playlist.json` still serves the site copy for stats, and canonical URLs and JSON-LD match the baseline. Ensure no already queued root-mode build can publish after the prefixed release.
6. **Keep the root mirror during the compatibility window.** Monitor job errors, mirror parity and site refreshes. To fall back, first confirm or repair parity from the prefix while it is still authoritative. Pause and drain both writers before moving both back to `mirror`, then switch both build consumers and explicitly rebuild if rolling back the reader path too. Keep the compatible binaries so persisted prefixed lyrics keys remain supported. Retiring root writes and migrating The Energy Hour to the per-artist lock are separate follow-ups.

## Working conventions

- Chat in Swedish; write "ungap" in lower case.
- Work on `feature/track-upload-admin`; merge with `git push origin HEAD:refs/heads/main`. Never stash, reset or switch branches (shared folder). Commit only your own files, never `.claude/`.
- Ask Anders before every commit and deploy, and before running anything against production.
- Never enter real credentials; local test values from `admin/scripts/serve-local.js` are fine.

## Done when

- New tracks get media, lyrics and an entry in `<artist>/playlist.json`, under a per-artist lock.
- The Energy Hour works without interruption: the app, the track pages and the build read the new path, the existing media stays where it is, and the build comparison shows no change to URLs, canonical URLs or JSON-LD.
- Tests cover a second (test) artist: its tracks never end up in The Energy Hour's playlist, and two artists can publish a track with the same slug without their lyrics colliding.
- A test exercises overlapping admin and media-job updates for the same artist. Both updates survive, updating an existing entry preserves its position, and a newly published track goes first.
- A build fixture mixes legacy and artist-prefixed lyrics URLs in The Energy Hour's playlist. Both lyrics texts appear on the correct generated track pages and canonical URLs and JSON-LD identifiers match the baseline.
- Deleting one artist's track leaves another artist's playlist entry and lyrics intact when both tracks have the same slug.
- Edit an existing The Energy Hour lyric at `lyrics/<slug>.txt` through admin and refresh the entry through media-job. The updated text is served at the exact original URL, the playlist retains that URL, and no ID-based lyrics object is created for that track.
- Publish first-time lyrics after the artist's cutover for both a new track and an already published track that previously had no lyrics. The object key is `<artistSlug>/lyrics/<trackId>.txt`, the playlist points to that object, and subsequent writes reuse it.
