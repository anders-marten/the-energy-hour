#!/usr/bin/env bash
set -euo pipefail

: "${AWS_ACCESS_KEY_ID:?Missing Trakks object storage access key}"
: "${AWS_SECRET_ACCESS_KEY:?Missing Trakks object storage secret key}"
: "${BUNNY_API_KEY:?Missing Bunny API key}"
: "${ARTIST:?Missing artist slug}"
if [[ ! "$ARTIST" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ || "${#ARTIST}" -gt 63 ]]; then
  echo 'Invalid Trakks artist slug' >&2
  exit 1
fi
site="https://trakks.org/$ARTIST"
canonical="$site/"
prefix=published
if [[ -n "${TRAKKS_TEST_SUFFIX:-}" ]]; then
  [[ "$TRAKKS_TEST_SUFFIX" =~ ^[a-f0-9]{10}$ ]]
  site="https://trakks-routing-$TRAKKS_TEST_SUFFIX.b-cdn.net/$ARTIST"
  prefix="routing-sandbox-$TRAKKS_TEST_SUFFIX"
fi
destination="s3://trakks-and134-hjalmar-pilot/$prefix/$ARTIST"
origin=https://s3.fr-par.scw.cloud
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

test -s dist/index.html
grep -Fq "rel=\"canonical\" href=\"$canonical\"" dist/index.html
grep -Eq '^[a-f0-9]{64}$' dist/content-version.txt
if [[ -n "${TRAKKS_TEST_SUFFIX:-}" ]]; then
  python3 - <<'PY'
from pathlib import Path
for page in Path("dist").rglob("*.html"):
    html = page.read_text(encoding="utf-8")
    if "</head>" not in html:
        raise ValueError(f"No head element in {page}")
    page.write_text(html.replace("</head>", '<meta name="robots" content="noindex">\n</head>', 1), encoding="utf-8")
PY
elif grep -riEq --include='*.html' 'noindex' dist; then
  echo 'Refusing to publish HTML containing noindex' >&2
  exit 1
fi

aws s3 sync dist/assets/ "$destination/assets/" --endpoint-url "$origin" \
  --acl public-read --cache-control 'public,max-age=31536000,immutable' --only-show-errors
# With TRAKKS_ARTIST_INDEX=directory the artist's page (the root index.html)
# is published by the Trakks homepage build instead; the track pages and the
# other files stay with the artist's build.
own_index=true
[[ "${TRAKKS_ARTIST_INDEX:-artist}" == directory ]] && own_index=false
excludes=(--exclude 'assets/*' --exclude content-version.txt)
[[ "$own_index" == true ]] || excludes+=(--exclude index.html)
aws s3 cp dist/ "$destination/" --recursive --endpoint-url "$origin" \
  --acl public-read "${excludes[@]}" \
  --cache-control 'public,max-age=60' --only-show-errors
# The copy above only adds and replaces. Remove the pages and lyrics of tracks
# that are no longer in the build (deleted in the admin). Pages of tracks that
# moved to another artist are in the build: they forward to the new address.
# A failed cleanup does not stop the publication; the next one tries again.
for directory in tracks lyrics "$ARTIST/lyrics"; do
  mkdir -p "dist/$directory"
  aws s3 sync "dist/$directory/" "$destination/$directory/" --delete --endpoint-url "$origin" \
    --acl public-read --cache-control 'public,max-age=60' --no-progress ||
    echo "::warning::Could not remove deleted files under $ARTIST/$directory"
done

# A single slow answer must not fail the publication: curl tries again after a
# timeout or a temporary server error. The time limit is per attempt.
retry=(--retry 2 --retry-delay 2)

purge() {
  printf 'AccessKey: %s\n' "$BUNNY_API_KEY" |
    curl -fsS --max-time 30 "${retry[@]}" --header @- --request POST --get \
      --data-urlencode "url=$1" --data-urlencode 'async=false' https://api.bunny.net/purge
}

echo "Purging $site/*"
purge "$site/*"
# An artist with a domain of its own (The Energy Hour) has its Trakks paths
# redirected there by a Bunny edge rule, all but content-version.txt. Its
# published pages are then checked at the bucket's website origin, which is
# what Bunny serves for every other artist.
check="$site"
moved=$(curl -sS --max-time 15 "${retry[@]}" -o /dev/null -w '%{redirect_url}' "$site/")
if [[ -z "${TRAKKS_TEST_SUFFIX:-}" && -n "$moved" && "$moved" != https://trakks.org/* ]]; then
  echo "$site/ redirects to $moved; checking pages at the origin"
  check="https://trakks-and134-hjalmar-pilot.s3-website.fr-par.scw.cloud/$prefix/$ARTIST"
fi
# Bunny can answer with the old copy for a few seconds after a purge. A page
# that differs is purged again (when it is served by Bunny) and looked at up
# to four times, 5 seconds apart, before the publication counts as failed.
looks=4
verify_live() {
  local file=$1 url=$2 look
  for ((look = 1; look <= looks; look++)); do
    if ((look > 1)); then
      echo "$url does not match the build yet; looking again ($look/$looks)"
      if [[ "$url" == "$site"/* ]]; then purge "$url"; fi
      sleep 5
    fi
    if curl -fsS --max-time 15 "${retry[@]}" -D "$tmp/headers" -o "$tmp/page" "$url" && cmp -s "$file" "$tmp/page"; then
      return 0
    fi
  done
  echo "$url still differs from $file after $looks looks" >&2
  cmp "$file" "$tmp/page" >&2 || true
  return 1
}
verify_page() {
  local file=$1 route=$2
  verify_live "$file" "$check/$route" || return 1
  if [[ -z "${TRAKKS_TEST_SUFFIX:-}" ]] && grep -iEq '^x-robots-tag:.*noindex' "$tmp/headers"; then
    echo "Unexpected noindex header on $site/$route" >&2
    return 1
  fi
}
[[ "$own_index" == true ]] && verify_page dist/index.html ''
while IFS= read -r -d '' track; do
  route=${track#dist/}
  verify_page "$track" "${route%index.html}"
done < <(find dist/tracks -type f -name index.html -print0)

aws s3 cp dist/content-version.txt "$destination/content-version.txt" --endpoint-url "$origin" \
  --acl public-read --cache-control no-cache --only-show-errors
purge "$site/content-version.txt"
verify_live dist/content-version.txt "$site/content-version.txt"
