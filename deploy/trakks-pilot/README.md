# Trakks hosting on Scaleway

This OpenTofu root started as the AND-134 pilot and now holds production:

- the bucket `trakks-and134-hjalmar-pilot`, which trakks.org is served from;
- the DNS records for `trakks.org` and `www.trakks.org` (`dns.tf`);
- the identity GitHub Actions publishes with, and its permissions
  (`publisher.tf`). Its API key is only in the GitHub environment;
- the pilot's Edge Services pipeline for `test.trakks.org` (`edge.tf`), which
  production does not use.

The state is in `ungap-live-tofu-state` under `trakks/site.tfstate` since
2026-12-15. Set the Scaleway keys as described in `deploy/bunny/README.md`
before `tofu init`. Never destroy this root: the bucket holds the live site.
The other roots are `deploy/infra/` and `deploy/bunny/`.

## Local review

From the repository root, run:

```sh
tofu -chdir=deploy/trakks-pilot init
tofu -chdir=deploy/trakks-pilot fmt -check
tofu -chdir=deploy/trakks-pilot validate
```

Before an authorized apply, use the intended Scaleway organization and inspect
the plan for pilot-only resources. The Starter plan is scoped to the new pilot
project and is billable. The bucket name must be globally unique. Override
`bucket_name` if it is already taken.

## DNS and verification after approval

- **DNS and TLS.** Edge Services binds only `test.trakks.org` and manages its
  certificate. Check the existing zone for conflicts before applying. Scaleway
  may create the CNAME automatically when the zone is managed there. Confirm
  it points to the `edge_endpoint` output before adding any record manually.
  Verify the TLS chain, renewal configuration and HTTP-to-HTTPS behavior.
- **Content.** Upload the Hjalmar artifact under `hjalmar/` and a pilot error
  page at `404.html`. The bucket uses a `public-read` ACL for anonymous object
  listing and correct 404 status. Grant public read to
  the uploaded static website objects, as in the AND-128 pilot. Use the
  pilot project's Object Storage credentials. Provisioning does not upload
  files. Keep the test host out of search indexes during the pilot and leave
  the intended production canonical on the Hjalmar pages.
- **Checks.** Verify the homepage, a deep track URL, assets, playlist, audio
  Range requests, redirects and a missing path returning 404. Purge a batch
  of exact Hjalmar URLs and verify a cached FUNKMA fixture stays unchanged.
  Verify any required browser CORS access against the existing media origin
  before considering the pilot complete.

The apex domain, the admin domain, media hosting and the production
publication workflow are outside this pilot.

## Static routing verification

The generated **Open in the app** link already uses `/hjalmar/?track=<id>`.
The browser handles that parameter. The pilot does not require a CDN redirect
for the manually entered variant `/hjalmar?track=<id>`.

On 30 November 2026 a disposable Scaleway website bucket with synthetic files
returned HTTP 403 for a missing object while its bucket ACL was private.
With a `public-read` bucket ACL, existing public content returned 200,
missing content returned 404, and an existing private object still returned
403. Anonymous S3 object listing also succeeded with the public bucket ACL.
The disposable bucket was removed. After approval the pilot bucket also
received a `public-read` ACL. The direct website endpoint and Bunny both
returned 200 for the existing track and 404 for a missing track.

A dedicated static bucket that contains only intentionally public objects
can use the static 404 behavior if public listing of its object keys is
acceptable. Keep any private files and media outside that bucket. The local
`bunny-routing.mjs` experiment remains an alternative if listing must stay
private. It is not attached to the Bunny Pull Zone.

## GitHub Actions pilot publication

The manual **Publish Trakks pilot** workflow accepts a successful main-branch
run of the existing build workflow. It downloads only the Hjalmar artifact
and requires `TRAKKS_PILOT_S3_ACCESS_KEY`, `TRAKKS_PILOT_S3_SECRET_KEY` and
`BUNNY_API_KEY` in the `trakks-pilot` environment. The S3 identity should be
limited to pilot object storage. The workflow keeps `noindex`, checks the new
track HTML and 404, and verifies FUNKMA stays cached. It writes the version
marker after verification.
