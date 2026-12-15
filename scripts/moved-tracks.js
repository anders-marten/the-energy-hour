// Tracks that have moved to another artist (admin, "Flytta till annan
// artist"). The old artist's build puts a small page at each old track
// address that forwards to the new one, and its artist page forwards old
// ?track=<id> links. A static page works the same on every host, without
// redirect rules in CloudFront or Bunny.
//
// The list comes from the build matrix (admin/scripts/list-build-targets.js)
// in MOVED_TRACKS, so this build needs no database of its own.
const { escapeHtml } = require("./track-page");

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** [{ id, slug, page, player }], or [] when nothing has moved. */
function movedTracks(json = process.env.MOVED_TRACKS) {
  const list = JSON.parse(json || "null") || [];
  return list.map(({ id, slug, page, player }) => {
    if (!/^[A-Za-z0-9-]{1,80}$/.test(id) || !SLUG.test(slug) || ![page, player].every((url) => /^https:\/\//.test(url))) {
      throw new Error(`Invalid moved track: ${JSON.stringify({ id, slug, page, player })}`);
    }
    return { id, slug, page, player };
  });
}

/** The page at a moved track's old address. */
function movedPage({ page }) {
  const url = escapeHtml(page);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>This track has moved</title>
  <link rel="canonical" href="${url}">
  <meta http-equiv="refresh" content="0; url=${url}">
</head>
<body>
  <p>This track has moved to <a href="${url}">${url}</a>.</p>
</body>
</html>
`;
}

module.exports = { movedTracks, movedPage };
