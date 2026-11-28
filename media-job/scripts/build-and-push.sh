#!/usr/bin/env bash
# Builds the media-job image and pushes it to the Scaleway Container
# Registry. There is no CI job for this (see deploy/infra/media-job.tf):
# run it manually after `tofu apply` has created the registry namespace, and
# again whenever media-job's code changes - the Job pulls :latest on every
# run, so no Terraform change is needed afterwards.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

ENDPOINT="$(python3 "$ROOT/deploy/tofu.py" output -raw media_job_registry_endpoint)"
IMAGE="$ENDPOINT/the-energy-hour-media-job:latest"

SECRET_KEY="${SCW_SECRET_KEY:?Set SCW_SECRET_KEY to the Scaleway API secret key used for registry login.}"
echo "$SECRET_KEY" | docker login "$ENDPOINT" -u nologin --password-stdin

# Serverless Jobs run on amd64; without this an Apple Silicon Mac builds arm64.
docker build --platform linux/amd64 -f media-job/Dockerfile -t "$IMAGE" .
docker push "$IMAGE"
echo "Pushed $IMAGE"
