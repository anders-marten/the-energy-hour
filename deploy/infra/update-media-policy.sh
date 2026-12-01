#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# != 3 || ( "$1" != plan && "$1" != apply ) || "$3" != /* ]]; then
  echo "Usage: bash update-media-policy.sh plan|apply INFRA_DIR /absolute/config.tfvars.json" >&2
  exit 2
fi

mode=$1
infra=$(cd "$2" && pwd -P)
config=$3
repo=$(cd "$(dirname "$0")/../.." && pwd -P)
lock="$infra/.media-policy.lock"
target=scaleway_object_bucket_policy.media

# Hold the local lock from the DB snapshot through the saved plan's apply.
# OpenTofu also locks the shared state and rejects a stale saved plan.
for ((waited=0; ; waited++)); do
  if mkdir "$lock" 2>/dev/null; then break; fi
  if ((waited >= 60)); then
    echo "Could not acquire media policy lock: $lock" >&2
    exit 1
  fi
  sleep 1
done
trap 'rm -f "$lock/artists.tfvars.json" "$lock/policy.tfplan"; rmdir "$lock"' EXIT

node "$repo/admin/scripts/list-build-targets.js" --bucket-policy-vars > "$lock/artists.tfvars.json"
tofu -chdir="$infra" plan -input=false -lock-timeout=60s -target="$target" \
  -var-file="$config" -var-file="$lock/artists.tfvars.json" -out="$lock/policy.tfplan"

# Targeting includes dependencies. Refuse any changes outside this policy.
if ! result=$(tofu -chdir="$infra" show -json "$lock/policy.tfplan" | jq -er --arg target "$target" '
  all(.resource_changes[]?;
    .change.actions == ["no-op"] or (.mode == "data" and .change.actions == ["read"]) or
    (.address == $target and (.change.actions == ["update"] or .change.actions == ["create"]))) as $safe |
  if $safe then
    [.resource_changes[]? | select(.address == $target and .change.actions != ["no-op"])] |
    if length == 0 then "unchanged"
    elif .[0].change.actions == ["create"] then "create"
    else
      def grants: .Statement[] | select(.Sid == "AdminPublishStub" and .Effect == "Allow");
      (.[0].change.before.policy | fromjson | grants) as $before |
      (.[0].change.after.policy | fromjson | grants) as $after |
      if ($before.Resource - $after.Resource | length) == 0 then "update" else "removes-grants" end
    end
  else empty end
'); then
  echo "The plan contains changes outside the media bucket policy." >&2
  exit 1
fi

if [[ "$result" == unchanged ]]; then
  echo "Media bucket policy already matches the database. No apply needed."
  exit 0
fi

if [[ "$mode" == apply ]]; then
  if [[ "$result" != update ]]; then
    echo "Policy creation and removal of admin grants require a separately reviewed plan." >&2
    exit 1
  fi
  tofu -chdir="$infra" apply -input=false -lock-timeout=60s "$lock/policy.tfplan"
fi
