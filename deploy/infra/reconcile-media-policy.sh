#!/usr/bin/env bash
set -euo pipefail
umask 077

repo=$(cd "$(dirname "$0")/../.." && pwd -P)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
bucket=the-energy-hour-media
project=2b51727e-5099-4e8e-ba86-70dab30a8261
read_policy() {
  scw object bucket-policy get "$bucket" project-id="$project" region=fr-par -o json |
    jq -eS 'if type == "string" then fromjson else . end | select(.Statement | type == "array")'
}

node "$repo/admin/scripts/list-build-targets.js" --bucket-policy-vars > "$tmp/artists.json"
read_policy > "$tmp/before.json"
jq -eS --arg bucket "$bucket" --slurpfile profiles "$tmp/artists.json" '
  def writer: .Sid == "AdminPublishStub" and .Effect == "Allow";
  select(.Version == "2023-04-17" and ([.Statement[] | select(writer)] | length) == 1) |
  .Statement |= map(if writer then
    select((.Action | index("s3:PutObject")) != null and (.Action | index("s3:GetObject")) != null) |
    select((.Resource | index($bucket + "/playlist.json")) != null and
           (.Resource | index($bucket + "/the-energy-hour/playlist.json")) != null) |
    .Resource |= (. + [$profiles[0].media_policy_artist_slugs[] |
      ($bucket + "/" + . + "/playlist.json"), ($bucket + "/" + . + "/lyrics/*")] | unique)
  else . end) |
  select(([.Statement[] | select(writer)] | length) == 1)
' "$tmp/before.json" > "$tmp/after.json"

if cmp -s <(jq -S '(.Statement[] | select(.Sid == "AdminPublishStub").Resource) |= sort' "$tmp/before.json") "$tmp/after.json"; then
  echo "Media bucket policy already matches the database. No update needed."
  exit 0
fi

# Serialize this workflow in GitHub and coordinate any manual policy apply
# separately. Check for an intervening change before replacing the policy.
read_policy > "$tmp/current.json"
cmp "$tmp/before.json" "$tmp/current.json"
scw object bucket-policy create "$bucket" "policy=$tmp/after.json" project-id="$project" region=fr-par
read_policy > "$tmp/verified.json"
jq -e --slurpfile expected "$tmp/after.json" '
  ([.Statement[] | select(.Sid == "AdminPublishStub").Resource[]] | sort) ==
  ([$expected[0].Statement[] | select(.Sid == "AdminPublishStub").Resource[]] | sort)
' "$tmp/verified.json" >/dev/null
echo "Media bucket policy updated and verified."
