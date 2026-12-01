# Trakks homepage and admin alias

## Admin

Plan with `enable_trakks_admin_dns=true` to add the CNAME and extend the private upload bucket's CORS allowlist to both admin origins. Keep `bind_admin_domain=true` and the existing admin hostname. Check the planned resources before applying. Once the CNAME resolves to the same Scaleway function endpoint, plan with `bind_trakks_admin_domain=true` as well. Verify that Scaleway reports the endpoint ready, then test login, email-code confirmation, and a presigned upload from the new host. Existing sessions are host-specific.

## Homepage

Run `node admin/scripts/build-trakks-directory.js /tmp/trakks-directory` with a profile database available to generate a static preview. The generator lists enabled artists with valid public publication markers. The Energy Hour links to its existing domain. A missing marker omits that artist; an unexpected response fails the build.

For each listed artist the generator also reads `<slug>/playlist.json` from the media origin (`TRAKKS_DIRECTORY_MEDIA_ORIGIN`, default `https://media.the-energy-hour.com`). The tracks are embedded in the page as JSON and shown as a slanted cover mosaic. The layout lives in `src/mosaic.js` and is shared with the artist pages. It is inlined into the page together with `admin/scripts/trakks-mosaic.js`. Pressing play unfolds a cover in place into a large tile with its controls. While those controls are on screen the player panel stays below the bottom edge. A missing playlist gives the artist no tiles; any other failed read fails the build. Tracks whose cover, audio or energy curve are not on the media origin are skipped or lose that field. The play buttons and the mini player take the artist's accent: the profile's `accent_color`, else `artists/<slug>/artist.json`, else `#f8f5ef`. The order is weighted random on each visit. Tracks released in the last 120 days, and undated tracks that are first in their playlist, are ten times as likely to come first and get the large tiles. The artist list below the mosaic is plain HTML and works without JavaScript.

After reviewing the page, set the repository variable `TRAKKS_DIRECTORY_ENABLED=true` to enable the two directory jobs in the existing deployment workflow. The directory runs after the artist publish jobs, including scheduled checks with no artist builds. It uses the existing profile reader and pilot publishing credentials. Only the default origin's root `index.html` is published, and Bunny is purged only for `/` and `/index.html`. The shared artist routing already excludes the root.
