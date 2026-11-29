# Handover: media and playlist per artist (AND-131)

Status: not started. Date: 2026-11-29. Code as of commit `232c8b1` on `main`.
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

### Proposed design

1. **Prefix per artist** for everything new: `<artistSlug>/playlist.json`, `<artistSlug>/lyrics/<slug>.txt`, `<artistSlug>/<trackId>-<hash>.m4a` and so on. Get the slug with a join on `energy_hour.artist` (both roles already have SELECT on it).
2. **Leave The Energy Hour's existing files where they are.** The playlist holds absolute URLs, so old entries keep pointing at root keys; only newly processed files get the prefix.
3. **The Energy Hour's playlist during the transition:** write both `playlist.json` (root) and `the-energy-hour/playlist.json` until everything reads the new path (app, build, stats, admin). Then stop writing the root file in a later commit, but keep the existing root object for a while (caches, old app versions).
4. **Lyrics:** new writes go to `<artist>/lyrics/<slug>.txt`. Either republish The Energy Hour's existing lyrics there, or keep `lyrics/` for it. Two artists can now have the same slug, so a shared `lyrics/` folder would collide.
5. **One lock per artist** instead of the global one, for example `pg_advisory_lock(hashtext('playlist:' || artist_slug))`. Admin and media-job must compute it the same way. Keep it outside the per-track range (`hashtext(track_id)`).
6. **Media-job:** `publishReadyTracks` groups ready tracks per artist and does one read-modify-write per artist playlist. `findBackfillTracks` and `processTrack` need the artist slug for keys.
7. **Fingerprint** (`content-version.txt`, deploy site-check): computed per artist from that artist's playlist. With one artist this changes nothing; it prepares AND-133.
8. **Config:** add the playlist path to `artists/the-energy-hour/artist.json` (for example `"playlistPath": "the-energy-hour/playlist.json"`), and have `fetch-playlist-data.js` and the app use it (the app can get it from the generated head, like `data-media-base`).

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
- **Build comparison:** keep proving that the-energy-hour.com is unchanged. Before changing anything, `npm run build` and copy `dist/` aside; after, build again and `diff -rq` (only `assets/` hashes may differ, plus deliberate head changes). `npm run build` rewrites the tracked `index.html` (generated blocks from live data): run `git checkout -- index.html` afterwards, or keep only deliberate changes to the `ARTIST_HEAD` block.

## Deploying

- Push to `main` runs `deploy.yml`: tests, admin migrations (`admin/scripts/migrate.sh`) and function deploy, then the site build and upload. The admin function needs a few seconds after the job ends before it serves new code.
- **media-job is not deployed by CI.** After changing `media-job/`, Anders runs `media-job/scripts/build-and-push.sh` himself with `SCW_SECRET_KEY` set (never extract that key yourself). The Scaleway job pulls `:latest` on its next run (every 2 minutes).
- Order matters: deploy readers that understand both paths first, then writers that start writing the new path.
- A scheduled run every 10 minutes rebuilds the site when the published playlist or lyrics change (site-check job).

## Working conventions

- Chat in Swedish; write "ungap" in lower case.
- Work on `feature/track-upload-admin`; merge with `git push origin HEAD:refs/heads/main`. Never stash, reset or switch branches (shared folder). Commit only your own files, never `.claude/`.
- Ask Anders before every commit and deploy, and before running anything against production.
- Never enter real credentials; local test values from `admin/scripts/serve-local.js` are fine.

## Done when

- New tracks get media, lyrics and an entry in `<artist>/playlist.json`, under a per-artist lock.
- The Energy Hour works without interruption: the app, the track pages and the build read the new path, the existing media stays where it is, and the build comparison shows no change to URLs, canonical URLs or JSON-LD.
- Tests cover a second (test) artist: its tracks never end up in The Energy Hour's playlist, and two artists can publish a track with the same slug without their lyrics colliding.
