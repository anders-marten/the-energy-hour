#!/usr/bin/env python3
"""Upload cover/thumbnail images to the media bucket and point playlist.json at them.

One-time migration of the legacy covers in scripts/legacy-covers/ (see
scripts/legacy-covers-manifest.json) to live beside the audio files in the
media bucket, instead of shipping with the site bucket under
public/images/covers/. Uses the credentials of the active Scaleway CLI
profile (never printed). Objects are named by content hash, so existing
objects are skipped and nothing is ever overwritten or deleted - the same
pattern as scripts/upload-audio.py.

playlist.json already points at the computed hash-based URLs (recomputing
the hash here reproduces the exact same key), so running this script is only
needed to actually place the files in the bucket; it is idempotent and safe
to re-run.

Usage:
  scripts/upload-images.py [--ids ID,ID,...] [--dry-run]
"""

import argparse
import hashlib
import json
import os
import subprocess
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE_DIR = ROOT / "scripts" / "legacy-covers"
MANIFEST = ROOT / "scripts" / "legacy-covers-manifest.json"
BUCKET = "the-energy-hour-media"
ENDPOINT = "https://s3.fr-par.scw.cloud"
REGION = "fr-par"
PUBLIC_BASE = "https://media.the-energy-hour.com"
CONTENT_TYPE = "image/jpeg"
CACHE_CONTROL = "public, max-age=31536000, immutable"


def scw_env():
    def config(key):
        return subprocess.check_output(["scw", "config", "get", key], text=True).strip()

    env = {k: v for k, v in os.environ.items() if not k.startswith("AWS_")}
    env.update(AWS_ACCESS_KEY_ID=config("access-key"), AWS_SECRET_ACCESS_KEY=config("secret-key"))
    return env


def aws(env, *args, check=True):
    return subprocess.run(["aws", *args, "--endpoint-url", ENDPOINT, "--region", REGION],
                          env=env, capture_output=True, text=True, check=check)


def sha256_8(path):
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()[:8]


def public_ok(url, size):
    request = urllib.request.Request(url, method="HEAD")
    with urllib.request.urlopen(request, timeout=30) as response:
        return (response.status == 200
                and response.headers.get("Content-Type") == CONTENT_TYPE
                and int(response.headers.get("Content-Length", -1)) == size)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--ids", help="comma-separated track ids (default: all in the manifest)")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    if args.ids:
        wanted = set(args.ids.split(","))
        missing = wanted - manifest.keys()
        if missing:
            sys.exit(f"ids not in {MANIFEST.name}: {', '.join(sorted(missing))}")
        manifest = {k: v for k, v in manifest.items() if k in wanted}

    env = None if args.dry_run else scw_env()
    failures = 0
    for track_id, entry in manifest.items():
        for kind, filename in (("cover", entry["cover"]), ("thumbnail", entry["thumbnail"])):
            path = SOURCE_DIR / filename
            key = f"{track_id}-{kind}-{sha256_8(path)}.jpg"
            url = f"{PUBLIC_BASE}/{key}"
            try:
                if args.dry_run:
                    print(f"would put {key}")
                    continue
                exists = aws(env, "s3api", "head-object", "--bucket", BUCKET, "--key", key, check=False).returncode == 0
                if not exists:
                    aws(env, "s3", "cp", str(path), f"s3://{BUCKET}/{key}", "--only-show-errors",
                        "--content-type", CONTENT_TYPE, "--cache-control", CACHE_CONTROL)
                if not public_ok(url, path.stat().st_size):
                    raise RuntimeError("public HEAD check failed")
                print(f"{'kept' if exists else 'put '} {url}")
            except Exception as error:
                failures += 1
                print(f"FAIL {track_id} {kind} {key}: {error}")

    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
