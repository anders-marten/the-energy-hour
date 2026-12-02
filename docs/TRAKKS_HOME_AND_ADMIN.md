# Trakks homepage and admin alias

## Admin

Plan with `enable_trakks_admin_dns=true` to add the CNAME and extend the private upload bucket's CORS allowlist to both admin origins. Keep `bind_admin_domain=true` and the existing admin hostname. Check the planned resources before applying. Once the CNAME resolves to the same Scaleway function endpoint, plan with `bind_trakks_admin_domain=true` as well. Verify that Scaleway reports the endpoint ready, then test login, email-code confirmation, and a presigned upload from the new host. Existing sessions are host-specific.

## Homepage

Run `node admin/scripts/build-trakks-directory.js /tmp/trakks-directory` with a profile database available to generate a static preview. The generator lists enabled artists with valid public publication markers. A missing marker omits that artist; an unexpected response fails the build.

For each listed artist the generator also reads `<slug>/playlist.json` from the media origin (`TRAKKS_DIRECTORY_MEDIA_ORIGIN`, default `https://media.the-energy-hour.com`). The tracks are embedded in the page as JSON and shown as a slanted cover mosaic. The layout lives in `src/mosaic.js` and is shared with the artist pages. It is inlined into the page together with `admin/scripts/trakks-mosaic.js`. Pressing play unfolds a cover in place into a large tile with its controls. While those controls are on screen the player panel stays below the bottom edge. A missing playlist gives the artist no tiles; any other failed read fails the build. Tracks whose cover, audio or energy curve are not on the media origin are skipped or lose that field. The play buttons and the mini player take the artist's accent: the profile's `accent_color`, else `artists/<slug>/artist.json`, else `#f8f5ef`. The order is weighted random on each visit. Tracks released in the last 120 days, and undated tracks that are first in their playlist, are ten times as likely to come first and get the large tiles. The artist list below the mosaic is plain HTML and works without JavaScript.

## Artist pages and the artist drawer

Every artist's page at `trakks.org/<slug>/` is the homepage with that artist chosen: the generator writes `<slug>/index.html` next to `index.html` from the same template. The page has a head with the artist's name, the start of their text and their latest track, and the mosaic shows only their tracks, newest first. All artists' tracks are embedded in every page.

The artist drawer hides behind the Trakks bar. A tap on the bar or a pull down opens it. It lists every artist with three covers, the number of tracks, the latest track and two lines of text, whoever released last first; on an artist's page it starts with "Alla artister". A swipe up, the grip line, the dimmed page or Escape closes it. Choosing an artist there, or following any link to an artist's page, changes the page in place and the address with `history.pushState`, so the music keeps playing. The chip with the artist's name in the bar, the wordmark row in the drawer and the browser's back button lead back to all artists.

The artist's own build still publishes the track pages, sitemap, `llms.txt` and `playlist.json` under its prefix. While `TRAKKS_DIRECTORY_ENABLED=true`, `publish-artist.sh` leaves out the build's root `index.html`, and the directory job publishes the generated page to `published/<slug>/index.html` instead. The Energy Hour's page is at `trakks.org/the-energy-hour/`; its track pages stay on the-energy-hour.com until that site moves to trakks.org and the old domain redirects there.

## Files at the root

The build also writes the files that sit next to the page at the root of trakks.org: `manifest.webmanifest`, the icons and `og-image.jpg` from `admin/trakks-home/`, `robots.txt`, `sitemap.xml` and `llms.txt`. The fonts (Bricolage Grotesque for the wordmark and headings, Inter for text) are self-hosted from `src/fonts/` and published next to the page as well. With the manifest and the Apple tags, the homepage can be installed as an app from Chrome on desktop and Android, and added to the home screen from Safari on iPhone. The page carries Open Graph and Twitter tags, JSON-LD for the site, every artist and every track, and a plain index of all tracks that links to each track's own page. `robots.txt` lists the root sitemap and the sitemaps of the artists hosted on trakks.org. The publish job uploads and purges only the files that changed, with `index.html` last.

After reviewing the page, set the repository variable `TRAKKS_DIRECTORY_ENABLED=true` to enable the two directory jobs in the existing deployment workflow. The directory runs after the artist publish jobs, including scheduled checks with no artist builds. It uses the existing profile reader and pilot publishing credentials. Only the root files and each artist's `index.html` are published, and Bunny is purged only for those URLs. The shared artist routing already excludes the root.
