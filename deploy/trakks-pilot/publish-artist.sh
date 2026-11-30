#!/usr/bin/env bash
set -euo pipefail

: "${AWS_ACCESS_KEY_ID:?Missing Trakks object storage access key}"
: "${AWS_SECRET_ACCESS_KEY:?Missing Trakks object storage secret key}"
: "${BUNNY_API_KEY:?Missing Bunny API key}"
case "${ARTIST:-}" in
  hjalmar|funkma) ;;
  *) echo 'Unsupported Trakks production artist' >&2; exit 1 ;;
esac
site="https://trakks.org/$ARTIST"
destination="s3://trakks-and134-hjalmar-pilot/published/$ARTIST"
origin=https://s3.fr-par.scw.cloud
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

test -s dist/index.html
grep -Fq "rel=\"canonical\" href=\"$site/\"" dist/index.html
grep -Eq '^[a-f0-9]{64}$' dist/content-version.txt
if grep -riEq --include='*.html' 'noindex' dist; then
  echo 'Refusing to publish HTML containing noindex' >&2
  exit 1
fi

aws s3 sync dist/assets/ "$destination/assets/" --endpoint-url "$origin" \
  --acl public-read --cache-control 'public,max-age=31536000,immutable' --only-show-errors
aws s3 cp dist/ "$destination/" --recursive --endpoint-url "$origin" \
  --acl public-read --exclude 'assets/*' --exclude content-version.txt \
  --cache-control 'public,max-age=60' --only-show-errors

purge() {
  printf 'AccessKey: %s\n' "$BUNNY_API_KEY" |
    curl -fsS --max-time 30 --header @- --request POST --get \
      --data-urlencode "url=$1" --data-urlencode 'async=false' https://api.bunny.net/purge
}

echo "Purging $site/*"
purge "$site/*"
verify_page() {
  local file=$1 route=$2
  curl -fsS --max-time 15 -D "$tmp/headers" -o "$tmp/page" "$site/$route"
  cmp "$file" "$tmp/page"
  if grep -iEq '^x-robots-tag:.*noindex' "$tmp/headers"; then
    echo "Unexpected noindex header on $site/$route" >&2
    return 1
  fi
}
verify_page dist/index.html ''
while IFS= read -r -d '' track; do
  route=${track#dist/}
  verify_page "$track" "${route%index.html}"
done < <(find dist/tracks -type f -name index.html -print0)

aws s3 cp dist/content-version.txt "$destination/content-version.txt" --endpoint-url "$origin" \
  --acl public-read --cache-control no-cache --only-show-errors
purge "$site/content-version.txt"
curl -fsS --max-time 15 -o "$tmp/version" "$site/content-version.txt"
cmp dist/content-version.txt "$tmp/version"
