# Handover: media and playlist per artist (AND-131)

Status: AND-131 (`739ff00`), AND-132 (`c294a9d`) and the AND-133 build pipeline (`00dcc98`) were verified in production on 2026-11-29. The artist-prefixed playlist is authoritative and the root media playlist remains mirrored. Hjalmar and FUNKMA are live at trakks.org. Shared Bunny routing, scheduled media policy reconciliation and database-driven publishing are verified in production.
Linear: [AND-131](https://linear.app/ungap-ab/issue/AND-131), project [Trakks – flera artister](https://linear.app/ungap-ab/project/trakks-flera-artister-fbb3d22dbec0).

This handover covers artist-specific media (AND-131), artist-scoped admin (AND-132), and per-artist builds and publication (AND-133).

## Background: where the platform is going

- The platform behind the-energy-hour.com becomes **Trakks**. Artists share the app, admin and SEO and get a site under `trakks.org/<artist>/`. The first Trakks paths are `/hjalmar/` and `/funkma/`. Scaleway manages DNS and the shared Object Storage bucket. Bunny serves trakks.org over HTTPS.
- **the-energy-hour.com stays exactly as it is.** It is an artist with its own domain on the same platform. Its URLs, canonical URLs, JSON-LD `@id`s, sitemap and llms.txt must not change, because it is indexed by Google and AI services. Every step so far was checked against a build of the previous site.
- Anders runs every artist himself for now (no self sign-up). Collaborations are published twice, so each track belongs to exactly one artist.

## Done so far

| Step | Commit | What |
|---|---|---|
| AND-129 (in progress) | `c675963` | Everything about The Energy Hour lives in `artists/the-energy-hour/artist.json`; `ARTIST=<slug>` picks it (default `the-energy-hour`). `scripts/site-content.js` exposes it as `ARTIST`. The home page `<head>` is a generated block (`ARTIST_HEAD`). The app reads the media origin from `link[data-media-base]`, the artist name from `meta[name=apple-mobile-web-app-title]` and the accent from `--accent`. Left: icons, favicon and Open Graph image still live in `public/images/`. |
| AND-130 (done) | `232c8b1` | Migration `admin/migrations/007_artists.sql`: table `energy_hour.artist`; The Energy Hour has id `6f1c3a52-0d1e-4d8a-9c55-2b7e4c1f9a01` and slug `the-energy-hour`. `track.artist_id` is NOT NULL and **defaults to The Energy Hour** during the transition. Slug is unique per artist (`track_artist_slug_key`). Applied in production. |

## The task

Give every artist its own place for the playlist, lyrics and new media files, without moving or breaking anything The Energy Hour has published.

### Layout before AND-131

Before AND-131, all objects lived in the root of one media bucket (`scaleway_object_bucket.media`, served as `https://media.the-energy-hour.com` through an Edge Services pipeline, `deploy/infra/media.tf`):

| What | Key | Written by | Read by |
|---|---|---|---|
| Playlist | `playlist.json` | admin `publishTrackEntry` (`admin/src/handler.js` ~l.455) and media-job `publishReadyTracks` (`media-job/src/handler.js` ~l.365) | app `loadPlaylist` (`src/app.js` ~l.809: `${MEDIA_BASE}/playlist.json`), build `scripts/fetch-playlist-data.js` (from `ARTIST.playlistDataUrl`, the bucket's S3 URL, to avoid the CDN cache), admin `listTracks` (playlist position), the deploy site-check (`--fingerprint`) |
| Lyrics | `lyrics/<slug>.txt` | admin `publishTrackEntry`, media-job `publishReadyTracks` (~l.399); URL built in `media-job/src/service.js` `buildPlaylistEntry` (`lyrics: mediaUrl(\`lyrics/${row.slug}.txt\`)`) | app (Discover), build (`fetch-playlist-data.js` keeps only URLs whose path **starts with `/lyrics/`**) |
| Audio, cover, thumbnail, energy | `<trackId>-<hash8>.m4a`, `<trackId>-cover-<hash8>.jpg`, `-thumbnail-`, `-energy-<hash8>.json` (`buildMediaObjectKey`, media-job `handler.js` ~l.157–188) | media-job | app, track pages (absolute URLs in the playlist) |
| Deleted with a track | `lyrics/<slug>.txt`, `tracks/<slug>/index.html`, media keys | admin `deleteTrack` (~l.397–415) | |

Both writers used the same Postgres advisory lock (`1000000000000`) around each read-modify-write. The Energy Hour retains that lock through the cutover. The shared implementation is in `scripts/artist-media.mjs`.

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
- **Admin, local:** `npm --prefix admin run serve` listens on the hard-coded port 4174. Another session may already run it (it then serves old code, because admin.html and the handler are read at start). To run a second one, use `.claude/launch.json`'s `admin-local` (port 4175, via a `--import` preload that overrides the port). Seed the local account with `node admin/scripts/seed-local-admin.js` after migrating. Local sign-in: `admin@example.com` / `local-dev-passphrase`; the code is printed in the server log. Restart the server after changing `admin/public/admin.html`.
- **Tests:** `npm test` and `npm run test:integration` in `admin/` and `media-job/` (the integration tests need the local stack). CI runs the same (`.github/workflows/deploy.yml`, job `media-job-test` starts the stack).
- **Build comparison:** keep proving that the-energy-hour.com is unchanged. Capture one playlist and its referenced lyrics as a fixture and build both revisions from that same input. Copy the baseline `dist/` aside and compare with `diff -rq` (expect the playlist schema change, asset hashes and deliberate head changes). `npm run build` rewrites the tracked `index.html` (generated blocks from live data): run `git checkout -- index.html` afterwards, or keep only deliberate changes to the `ARTIST_HEAD` block.

## AND-131 production verification — 2026-11-29

- **Root-mode release.** `739ff00` reached `main`. Migration `008_lyrics_object_key.sql` applied, admin reached `ready` and returned HTTP 200 from `/health`, and the deployed site read the root playlist. A separate Scaleway media-job run verified the packaged handler and shared module against the commit's file hashes and completed successfully in `root` mode. [Release workflow](https://github.com/anders-marten/the-energy-hour/actions/runs/46299154675)
- **Mirror creation.** Terraform applied scoped admin writes for the prefixed playlist and lyrics, plus explicit delete access for legacy and prefixed lyrics. Admin and media-job moved to `mirror`. Scaleway run `f9735a14-6872-4561-befd-6dbca37eaa41` seeded the prefix. Direct object-storage reads matched byte for byte, and the prefix was publicly readable via the media domain.
- **Authority switch.** Admin access and job starts were paused. The admin request timeout elapsed and no active or queued job runs remained. After checking parity again, both writers were switched to `prefixed`. Admin access and the two-minute schedule were restored. Scaleway run `36c55d7b-2dfa-45c7-903b-ef94920278c1` verified under the shared lock that the code wrote the unchanged payload to the prefix first and mirrored it to the root. The two objects still matched byte for byte.
- **Reader switch.** The GitHub Actions repository variable `TEH_PLAYLIST_MODE` was set to `prefixed`. An explicit production build succeeded. Chrome requested `https://media.the-energy-hour.com/the-energy-hour/playlist.json` and received HTTP 200. The prefix, media root mirror, and `https://the-energy-hour.com/playlist.json` for stats were identical byte for byte, with 64 tracks. The stats endpoint responded. The first scheduled check ran in `prefixed` mode and its fingerprint matched the live site. Both writers were confirmed in `prefixed` after the release. [Explicit build](https://github.com/anders-marten/the-energy-hour/actions/runs/46301103559) · [Scheduled check](https://github.com/anders-marten/the-energy-hour/actions/runs/46301426473)

## AND-132 production verification — 2026-11-29

- Migrations `009_admin_users.sql` and `010_artist_profiles.sql` were applied while the previous admin version was still serving requests. The first superadmin was provisioned through the interactive bootstrap. Its email was set to `admin@ungap.com` while preserving the account ID, role and passphrase hash. The GitHub Actions variable `ADMIN_SUPERADMIN_EMAIL` in `production` has the same value.
- Commit `c294a9d` was pushed to `main`. Admin integration tests passed in CI, the deploy guard verified the configured superadmin, and both the admin and site deploy jobs succeeded. The admin function reached `ready`, answered `/health` and retained `TEH_PLAYLIST_MODE=prefixed`. [Production workflow](https://github.com/anders-marten/the-energy-hour/actions/runs/46309444162)
- The operator completed the passphrase and email-code sign-in. In Chrome, the authenticated admin showed The Energy Hour and Hjalmar in the artist picker, 64 tracks for The Energy Hour, and the superadmin-only **Ny artist** and **Redigera artist** controls. The two-artist membership and mutation isolation checks ran against the local stack and in CI.
- `ARTIST=<slug> npm run build:profile` reads a database profile into one snapshot for the local build. A DB-only test artist produced its own canonical links, JSON-LD and track page. With the same local playlist and lyrics fixture, The Energy Hour's prefixed before/after builds were byte-identical. Production continues to build The Energy Hour from its checked-in configuration.

## AND-133 production verification — 2026-11-29

- Migration `011_artist_build_activation.sql` was recorded in production before the push. GitHub Actions reads enabled artist profiles through `ARTIST_PROFILE_DATABASE_URL` in the `production` environment using a dedicated database reader and TLS. The reader currently uses Scaleway's broader read-only permission, which also allows reads of `admin_user`. The database-driven matrix selected `hjalmar` and `the-energy-hour`. [Initial workflow](https://github.com/anders-marten/the-energy-hour/actions/runs/46317161072)
- Hjalmar's `artist-site-hjalmar` artifact was downloaded and checked. It contained the homepage with canonical `https://trakks.org/hjalmar/`, a one-track playlist and `content-version.txt`. GitHub Actions also saved `artist-version-hjalmar`. At this stage the Trakks output remained in GitHub Actions. [Hjalmar site artifact](https://github.com/anders-marten/the-energy-hour/actions/runs/46317161072/artifacts/15332566095) · [Hjalmar fingerprint artifact](https://github.com/anders-marten/the-energy-hour/actions/runs/46317161072/artifacts/15332880413)
- The first attempt uploaded The Energy Hour and purged Scaleway Edge Services. AWS rejected the CloudFront job's OIDC role assumption because the trust policy expected `repo:anders-marten/the-energy-hour:ref:refs/heads/main`, while the job uses `repo:anders-marten/the-energy-hour:environment:production`. The trust policy for `the-energy-hour-github-cloudfront-invalidate` now matches that exact environment subject. GitHub allows only `main` in `production`, and the AWS role retains its permissions on the existing distribution. [GitHub OIDC reference](https://docs.github.com/en/actions/reference/security/oidc)
- The rerun succeeded. AWS confirmed that invalidation `I912DUDBAUHAX0K8E35KER5FEH` for `/*` on distribution `E27BVM56VP6GE4` reached `Completed`. The Energy Hour served build `00dcc98` with its existing homepage canonical and the artist-prefixed playlist path. The track page `/tracks/tokyo/` and stats API responded. The site-local `/playlist.json`, prefixed media playlist and media root mirror matched byte for byte and contained 64 tracks. [Successful rerun](https://github.com/anders-marten/the-energy-hour/actions/runs/46317161072/attempts/2)

## FUNKMA production verification (AND-135) — 2026-11-30

- Admin has write access to `funkma/playlist.json` (`4da69b9`). Commit `d6bf050` added FUNKMA to the same scheduled publishing flow as Hjalmar. Each artist has a separate prefix in the shared Scaleway bucket and a corresponding Bunny route.
- In production admin, select FUNKMA and open **T Funk - 2026**. The test added a final period to the teaser so it reads “En modernisering av Funkmas låt T-Funk.” Admin reported **Sparat och publicerat**, and the updated text was verified in the artist playlist at the storage origin. The period remains in production.
- The next scheduled GitHub Actions run succeeded. Its only artist build and publish jobs were `Build funkma` and `Publish funkma`. The Bunny purge was scoped to `https://trakks.org/funkma/*`. A Hjalmar JS asset returned `HIT` with the same cache timestamp, edge storage ID and ETag before and after the run. [Scheduled run](https://github.com/anders-marten/the-energy-hour/actions/runs/46488935380)
- The FUNKMA homepage, track page and `content-version.txt` each returned HTTP 200 and matched the run's build artifact byte for byte. The track page contained the updated teaser. [Homepage](https://trakks.org/funkma/) · [T Funk - 2026](https://trakks.org/funkma/tracks/t-funk-2026/)

## Remaining work

- **Keep the media root mirror active until further notice.** Admin and media-job run with `TEH_PLAYLIST_MODE=prefixed`, which writes `the-energy-hour/playlist.json` first and mirrors it to the media bucket's `playlist.json`. Media-job also checks and repairs the mirror on its regular runs. Keep the site-local `/playlist.json` for stats.
- **Production mode is the Terraform default.** `teh_playlist_mode` defaults to `prefixed`, so applies keep it without extra flags. Changing modes means changing that default in a reviewed change. The CI reader setting is the separate repository variable `TEH_PLAYLIST_MODE=prefixed`.
- **Updates to the media policy.** With the database reader configured, run `bash deploy/infra/update-media-policy.sh plan deploy/infra /absolute/config.tfvars.json` to preview a policy-only run. The script holds a local lock from the database read through the plan and, in `apply` mode, through the apply. It refuses plans that change other resources. OpenTofu also locks the shared state and rejects stale saved plans. For full infrastructure plans, generate fresh inputs with `node admin/scripts/list-build-targets.js --bucket-policy-vars > "$policy_vars"` and pass that file alongside the normal infrastructure vars.
- The policy script applied successfully to a disposable bucket in the Scaleway pilot project. A repeat plan had no changes. The pilot identity wrote and read an activated artist's playlist and ID-based lyrics, received a denial for an unrelated write, and wrote identical prefixed and root playlists through the shared writer. The temporary key and bucket were removed.
- **Retire root writes only after a separate decision.** Monitor mirror parity and job errors in the meantime. If a rollback is needed, verify or repair parity from the prefix first. Pause and drain both writers before moving them together to `mirror`. If rolling back the reader path too, switch the repository variable and trigger an explicit rebuild. Keep the compatible code that supports existing prefixed lyrics keys.
- **Keep The Energy Hour on the existing advisory lock until a coordinated follow-up.** Other artists already use per-artist locks. Any future lock switch for The Energy Hour must apply to both writers after old instances have drained.

## Trakks onboarding verification — 2026-11-30

- **Shared Bunny routing verified in test.** Pull Zone `trakks-routing-cec7aafe3b` points at a dedicated prefix on the Scaleway website origin. The origin resolves directory URLs to `index.html` and serves asset files directly. One shared Bunny redirect matches slashless artist and track paths and sends them to `https://%{Url.Hostname}%{Url.Directory}%{Url.Filename}/?%{Request.QueryString}`. After configuring the zone and rule, uploading the third synthetic artist alone was sufficient. The homepage, deep track page, CSS and JS returned HTTP 200 and matched the uploaded files. A missing track returned 404 and the slash redirect preserved `?track=probe`. Test HTML has `noindex`. [Test homepage](https://trakks-routing-cec7aafe3b.b-cdn.net/routing-gamma-cec7aafe3b/) · [Test track](https://trakks-routing-cec7aafe3b.b-cdn.net/routing-gamma-cec7aafe3b/tracks/en-djup-lat/)
- **GitHub Actions verification.** Commit `e41a2b9` reached `main` with `[skip ci]` and added the manual test workflow and the publisher's test mode. The test job seeds an isolated PostgreSQL service from `TRAKKS_TEST_ARTIST_PROFILES` and reads playlists from `TRAKKS_TEST_PLAYLIST_DATA_BASE_URL` in the `trakks-pilot` environment. Both test artists had matching published fingerprints before the change. After a teaser edit, the schedule selector chose only `matrix-new-de5b6e3c27`. GitHub Actions built and published that artist and used `BUNNY_API_KEY` to purge its URL prefix and version marker. The updated teaser was live with `noindex`. The control artist `routing-gamma-cec7aafe3b` retained the same cached object on the same Bunny edge storage and its fingerprint was unchanged. No production workflow ran for the commit. To repeat, change only the test artist's playlist and dispatch with those two slugs. [Successful run](https://github.com/anders-marten/the-energy-hour/actions/runs/46511345463) · [Test track](https://trakks-routing-cec7aafe3b.b-cdn.net/matrix-new-de5b6e3c27/tracks/tokyo/)

## Artist onboarding in production

- **Shared Bunny routing.** The shared origin override is first in zone `7108041`; the original Hjalmar and FUNKMA overrides remain enabled below it for rollback. The shared redirect adds trailing slashes to artist and track URLs and preserves the query string, including encoded values. After a purge of the reference URLs, both artists' homepages, track pages and JavaScript returned HTTP 200 on cache misses and matched the baseline byte for byte. The root, reserved paths and missing tracks retained their 404 responses. Force SSL still redirects with 301. [Bunny Edge Rules](https://dash.bunny.net/cdn/7108041/edge-rules)
- **Media policy.** The manual OpenTofu apply changed only `scaleway_object_bucket_policy.media`. It retained admin's write grants for both The Energy Hour playlist keys and added exact playlist and lyrics grants for Hjalmar and FUNKMA. Admin's production storage identity was verified with conditional writes that left both existing artist playlists intact, plus a successful write, read and cleanup of a temporary lyrics object under each artist.
- **Scheduled policy reconciliation.** Commit `0480311` enabled a separate GitHub Actions workflow every ten minutes, at minute 07, 17, 27, 37, 47 and 57 UTC. It reads enabled profiles and the live bucket policy, adds missing admin playlist and lyrics grants, and leaves grant removal to a separate review. The job uses a dedicated production key with project-level bucket-policy access and no access to the shared OpenTofu state. State access was denied in testing. Rotate the key before it expires on 2027-02-28. The first scheduled run was a no-op and verified the root mirror. [First policy run](https://github.com/anders-marten/the-energy-hour/actions/runs/46523286224)
- **Database-driven publishing.** Production revision `6f4479f` selects enabled Trakks artists whose live policy grants are present and compares their content with the published `content-version.txt`. A missing marker selects an eligible artist with a readable playlist for its first publication. After the teaser edit on **T Funk - 2026**, the scheduled workflow selected, built and published only `funkma`. Bunny purged only FUNKMA's prefix and version marker. The updated teaser was live, and a Hjalmar JavaScript asset retained its cache timestamp, edge storage ID and ETag. Hjalmar's published fingerprint was unchanged. The Energy Hour media root, prefixed playlist and site-local `/playlist.json` for stats matched byte for byte with 64 tracks. [Scheduled production run](https://github.com/anders-marten/the-energy-hour/actions/runs/46525649734) · [Published track](https://trakks.org/funkma/tracks/t-funk-2026/)

For a routing rollback, restore the saved rule order and disable the shared rules. To restore an earlier media policy, pause scheduled reconciliation before applying the reviewed policy through OpenTofu. To roll back the publishing matrix, restore the previous workflow and publisher together. Keep the last published sites available and keep The Energy Hour mirroring in `prefixed` mode.

## Next pilot — AND-139

- Package the verified selector, builder and publisher with their runtime dependencies in a versioned OCI image in Scaleway Container Registry. Keep CI responsible for code tests and image builds. Use a Scaleway cron trigger and a manual start for the pilot, with runtime credentials and fixtures scoped to the test environment.
- Demonstrate a full scheduled run without calls to GitHub during execution. Change one test playlist and compare against published fingerprints. Verify a single artist build and publication, URL-scoped Bunny purge, unchanged control cache and fingerprint, and `noindex` on published test pages.
- Simulate one artist's publication failure and overlapping invocations. Verify other artists can continue, the failed artist can retry and the published fingerprint advances only after the public pages have been checked. Document logs, alerts, runtime and cost.
- Plan a separate production decision and cutover with one active site publisher at a time. Include draining the GitHub schedule, enabling Scaleway, and restoring the previous scheduler if needed. Retain the existing production policy reconciliation and The Energy Hour root mirror during the pilot. [AND-139](https://linear.app/ungap-ab/issue/AND-139/prova-innehallspublicering-via-scaleway-serverless-jobs)

### Other onboarding follow-ups

- Repeat the production onboarding check when the next real artist is activated. Confirm the policy grants before first track submission, then follow the first scheduled site publication. The production matrix verification used the already active FUNKMA.
- Confirm artist-specific icons and Open Graph images. [AND-129](https://linear.app/ungap-ab/issue/AND-129/artistkonfiguration-flytta-det-hardkodade-om-the-energy-hour-till-en)
- Stats accept the tracks of every artist in `trakks.org/sitemap.xml`, and the Trakks player reports them all. Listens are stored per track id, without the artist. Keep The Energy Hour's site-local `/playlist.json` available to stats. Verify scoped admin bucket permissions and a readable media playlist for each artist before enabling publication.
- Replace the temporary database-wide read permission with `CONNECT` and the required artist column grants when available. Remove the temporary Scaleway admin elevation on `energy_hour_admin_app` if it is still present.

## Working conventions

- Chat in Swedish; write "ungap" in lower case.
- The shared folder stays on `main`. Make every change in a git worktree of its own, on its own branch from `origin/main`, and merge it with a pull request. Never stash, reset or switch branches in the shared folder. Commit only your own files, never `.claude/`.
- Ask Anders before every commit and deploy, and before running anything against production.
- Never enter real credentials; local test values from `admin/scripts/serve-local.js` are fine.

## Acceptance checks

- New tracks get media, lyrics and an entry in `<artist>/playlist.json`, under the matching playlist lock. The Energy Hour keeps its existing lock during the compatibility window.
- The Energy Hour works without interruption: the app, the track pages and the build read the new path, the existing media stays where it is, and the build comparison shows no change to URLs, canonical URLs or JSON-LD.
- Tests cover a second (test) artist: its tracks never end up in The Energy Hour's playlist, and two artists can publish a track with the same slug without their lyrics colliding.
- A test exercises overlapping admin and media-job updates for the same artist. Both updates survive, updating an existing entry preserves its position, and a newly published track goes first.
- A build fixture mixes legacy and artist-prefixed lyrics URLs in The Energy Hour's playlist. Both lyrics texts appear on the correct generated track pages and canonical URLs and JSON-LD identifiers match the baseline.
- Deleting one artist's track leaves another artist's playlist entry and lyrics intact when both tracks have the same slug.
- Edit an existing The Energy Hour lyric at `lyrics/<slug>.txt` through admin and refresh the entry through media-job. The updated text is served at the exact original URL, the playlist retains that URL, and no ID-based lyrics object is created for that track.
- Publish first-time lyrics after the artist's cutover for both a new track and an already published track that previously had no lyrics. The object key is `<artistSlug>/lyrics/<trackId>.txt`, the playlist points to that object, and subsequent writes reuse it.

## Moving a track to another artist

An owner of both artists (or a superadmin) moves a published track from its
Mer tab in the admin, "Flytta till annan artist…" (`moveTrack` in
`admin/src/handler.js`).

- The track keeps its id, so its listening statistics follow it. Audio, cover,
  texts, release facts and links are unchanged, the label included. The media
  files stay under their old object keys; only the lyrics file is written again,
  under the new artist's prefix.
- It is placed by release date in the new artist's playlist and is no longer
  featured. It has one home: it leaves the old artist's playlist.
- The move is refused while the track is being processed, and when the new
  artist already has a track with the same address.
- `energy_hour.track_move` remembers the old address. The view
  `energy_hour.moved_track` gives it to the builds through the build matrix
  (`MOVED_TRACKS`, `scripts/moved-tracks.js`): the old artist's site gets a page
  at the old address that forwards to the new one, and its artist page forwards
  old `?track=<id>` links. Moving the track back removes the forwarding.
