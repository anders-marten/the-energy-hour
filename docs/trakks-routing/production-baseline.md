# Trakks production routing baseline and proposed rules

Captured 2026-11-30 from production using read-only requests. The deployed Git revision was `a0dda37490fd0857a6486465cc3645572659bd08`. The [media policy snapshot](media-policy-baseline.json) is the live Scaleway policy for `the-energy-hour-media`, decoded from the CLI response and saved as JSON.

## Bunny baseline

Pull Zone `7108041`, named `trakks-hjalmar-pilot`, serves `trakks.org`. Its default origin is `https://trakks-and134-hjalmar-pilot.s3-website.fr-par.scw.cloud`. The apex certificate is active and HTTP redirected to HTTPS with 301. The HTTPS root returned 404.

| Order | Rule | Request URL, match any | Action |
|---|---|---|---|
| 1 | Trakks public Hjalmar build | `https://trakks.org/hjalmar/*` | Override Origin URL |
| 2 | FUNKMA production published funkma prefix | `https://trakks.org/funkma/*` | Override Origin URL |

Both actions use `https://trakks-and134-hjalmar-pilot.s3-website.fr-par.scw.cloud/published%{Request.Path}`. This is a rollback reference transcribed from the dashboard. [Production Edge Rules](https://dash.bunny.net/cdn/7108041/edge-rules)

## HTTPS probes

Both homepages, linked tracks and JS assets returned HTTP 200. The page canonicals matched the requested public URLs and no `noindex` was found in the HTML. Unknown tracks returned 404. The slashless Hjalmar homepage returned 302 to `/hjalmar/`. The slashless FUNKMA homepage returned 404.

| Artist | Homepage | Track | JS asset | Published fingerprint |
|---|---|---|---|---|
| Hjalmar | [Homepage](https://trakks.org/hjalmar/) | [Skog med Siri Edit](https://trakks.org/hjalmar/tracks/skog-med-siri-edit/) | `/hjalmar/assets/index-E7dOiYrO.js` | `f2d297a78e919b06ec8075bad23227145abbfb5658476ca397457b15a1169482` |
| FUNKMA | [Homepage](https://trakks.org/funkma/) | [T Funk - 2026](https://trakks.org/funkma/tracks/t-funk-2026/) | `/funkma/assets/index-BgTGXEUH.js` | `7d93f8d1dd5414466625308395dd2e95e3a4d9865101e000f25bc057e7c929a7` |

| Artist | Homepage SHA-256 | Track SHA-256 | Asset SHA-256 |
|---|---|---|---|
| Hjalmar | `609a8b809c6cb94dff73cf22f525df5b31ce60a63d67508f33f4384fe73eed11` | `fbd34fd654dc1e2f9abf667931f8dbb17f8c49c299574a88ed0ec987d2417fac` | `6db6523ceb1e678a0d51961a88e4fddf95be6d30d1d572607d1454dddfeae8dd` |
| FUNKMA | `7b5b70f19944834f9979173385b099557b227a72fa7dfda8793acbeefc86b8f4` | `143e264870c657e28e65b2086c9448400de833c1114edf6afc3d35ab714269b7` | `14ae65648b4c9330c315366d2148369b832a02f8359e3c1f8ee8ccf3f1342171` |

The Energy Hour's media root `playlist.json`, media `the-energy-hour/playlist.json` and site-local `/playlist.json` for stats matched byte for byte. Each contained 64 tracks. SHA-256 was `e9951839a1b58a458b110c5c84d5d233a1cdf6482eb100349a410fefa1b5503f`.

## Proposed shared rules

Keep the existing default origin and Force SSL. Configure the following on the production apex only. The reserved first segments used by the zone must be excluded from both rules. Include `published`, `routing-sandbox-*`, `.well-known`, and the separately routed or reserved paths `api`, `admin`, and `test`. Match exclusions both for the segment itself and for paths below it. Keep the apex root and root-level files on the default origin.

1. **Canonical slash.** Redirect with 302 to `https://%{Url.Hostname}%{Url.Directory}%{Url.Filename}/?%{Request.QueryString}`. Match either `pattern:^https://trakks%.org/[a-z0-9%-]+$` or `pattern:^https://trakks%.org/[a-z0-9%-]+/tracks/[a-z0-9%-]+$`, subject to the exclusions above. The corresponding rule was verified on the test hostname with and without a query string.
2. **Shared published origin.** Match `pattern:^https://trakks%.org/[a-z0-9%-]+/.*$`, subject to the same exclusions. Override the origin to `https://trakks-and134-hjalmar-pilot.s3-website.fr-par.scw.cloud/published%{Request.Path}`. One rule covers artist homepages, nested track pages, assets and fingerprint files. The Scaleway website origin supplies directory indexes and 404 responses.

## Shared override verification in Bunny test

On 2026-11-30 the test zone `7112535` ran the shared origin template against a separate fixture directory, using the test hostname and a query condition `?originprobe=a78c21e98f*` to limit the rule to probe requests. The homepage and deep track under the new `origin-probe-a78c21e98f` prefix returned HTTP 200 on `cdn-cache: MISS` and contained markers available only at the override origin. An unknown track returned 404. Following slashless homepage and track redirects preserved `originprobe=a78c21e98f&track=probe%2B1&view=detail` in the public URL. Scaleway served static bytes, so this verified the public redirect and successful routing with a query rather than logging the query received by the origin. [Test homepage](https://trakks-routing-cec7aafe3b.b-cdn.net/origin-probe-a78c21e98f/?originprobe=a78c21e98f) · [Test rules](https://dash.bunny.net/cdn/7112535/edge-rules)

The test root served its original body on a fresh cache miss after an exact-URL purge. The reserved paths `/api/`, `/admin/`, `/test/`, `/published/`, `/routing-sandbox-probe/` and `/.well-known/` returned 404 on cache misses even though their fixtures existed in the override directory. Bunny permits at most five trigger values per condition. The origin rule uses one `Match none` condition for the first five exclusions. The artist pattern itself excludes `/.well-known/` because it starts with a dot. Apply equivalent exclusions to the production slash redirect too.

During cutover, place the shared override before the two artist-specific overrides and keep the original rules available for rollback. Use a fresh cache miss for each origin check because Bunny evaluates origin rules after cache lookup. Verify the baseline probes and confirm that a cache purge scoped to a test or newly published artist leaves another artist's cached asset intact. Disable the old overrides only after the shared rule passes. To roll back, re-enable the old overrides in their baseline order and disable the new rules. Keep HTTPS settings and the default origin intact. [Bunny ordering and cache layers](https://bunny.net/docs/cdn/edge-rules/ordering) · [Bunny URL patterns](https://bunny.net/docs/cdn/edge-rules/pattern-matching)

## Production routing cutover

The shared origin override is first in zone `7108041`. The two artist-specific overrides remain enabled below it as rollback rules. The shared slash redirect is also active and excludes both exact reserved paths and paths below them. The default origin and Force SSL remain in place.

After an exact purge of seven reference URLs, both artists' homepages, track pages and JavaScript assets returned 200 on Bunny cache misses and matched the baseline SHA-256 values. Slashless homepages and track URLs redirected with `track=probe%2B1&view=detail` intact. The apex root, reserved routes and missing tracks returned 404 without a redirect. HTTP still redirected to HTTPS with 301. The policy job and database-driven production publishing remain pending. [Production Edge Rules](https://dash.bunny.net/cdn/7108041/edge-rules)
