#!/usr/bin/env python3
"""Publish playlist.json and lyrics to the media bucket.

Reads scripts/legacy-playlist/ (the current manually maintained source -
eventually this will be replaced by admin's publish step) and uploads it to
the media bucket at stable keys: playlist.json and lyrics/<file>.txt. Unlike
audio/cover/thumbnail, these are not content-hash named: they are mutable,
not immutable, and scripts/fetch-playlist-data.js always pulls the current
version at build time, so every push overwrites the existing object rather
than being skipped. Uses the credentials of the active Scaleway CLI profile
(never printed).

Usage:
  scripts/publish-playlist-data.py [--dry-run]
"""

import argparse
import json
import os
import subprocess
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE_DIR = ROOT / "scripts" / "legacy-playlist"
BUCKET = "the-energy-hour-media"
ENDPOINT = "https://s3.fr-par.scw.cloud"
REGION = "fr-par"
PUBLIC_BASE = f"{ENDPOINT}/{BUCKET}"
CACHE_CONTROL = "no-cache"


def scw_env():
    def config(key):
        return subprocess.check_output(["scw", "config", "get", key], text=True).strip()

    env = {k: v for k, v in os.environ.items() if not k.startswith("AWS_")}
    env.update(AWS_ACCESS_KEY_ID=config("access-key"), AWS_SECRET_ACCESS_KEY=config("secret-key"))
    return env


def aws(env, *args):
    subprocess.run(["aws", *args, "--endpoint-url", ENDPOINT, "--region", REGION],
                   env=env, check=True)


def public_ok(url, size):
    request = urllib.request.Request(url, method="HEAD")
    with urllib.request.urlopen(request, timeout=30) as response:
        return response.status == 200 and int(response.headers.get("Content-Length", -1)) == size


def upload(env, path, key, content_type, dry_run):
    url = f"{PUBLIC_BASE}/{key}"
    if dry_run:
        print(f"would put {key}")
        return
    aws(env, "s3", "cp", str(path), f"s3://{BUCKET}/{key}", "--only-show-errors",
        "--content-type", content_type, "--cache-control", CACHE_CONTROL)
    if not public_ok(url, path.stat().st_size):
        raise RuntimeError(f"public HEAD check failed for {key}")
    print(f"put {url}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    playlist_path = SOURCE_DIR / "playlist.json"
    tracks = json.loads(playlist_path.read_text(encoding="utf-8"))

    env = None if args.dry_run else scw_env()
    upload(env, playlist_path, "playlist.json", "application/json; charset=utf-8", args.dry_run)

    uploaded = 0
    for track in tracks:
        pointer = (track.get("lyrics") or "").strip()
        if not pointer.startswith("/lyrics/") or not pointer.endswith(".txt"):
            continue
        key = pointer.lstrip("/")
        path = SOURCE_DIR / key
        upload(env, path, key, "text/plain; charset=utf-8", args.dry_run)
        uploaded += 1

    print(f"{'Would publish' if args.dry_run else 'Published'} playlist.json and {uploaded} lyrics files.")


if __name__ == "__main__":
    main()
