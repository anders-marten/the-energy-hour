#!/usr/bin/env python3
"""Publish playlist.json and lyrics to the media bucket.

Reads scripts/legacy-playlist/ (the current manually maintained source -
eventually this will be replaced by admin's publish step) and merges it
into playlist.json in the media bucket by track id, then uploads any
referenced lyrics files. Unlike audio/cover/thumbnail, these are not
content-hash named: they are mutable, not immutable, and
scripts/fetch-playlist-data.js always pulls the current version at build
time, so every push overwrites the existing playlist.json object rather
than being skipped.

The merge (rather than a blind overwrite) matters because media-job
publishes admin-managed tracks to the same playlist.json - see its
publishReadyTracks() in media-job/src/handler.js, which this mirrors.
There is no locking between the two writers yet (fine while there is a
single admin user - see the README roadmap for later concurrency).

Uses the credentials of the active Scaleway CLI profile (never printed).

Usage:
  scripts/publish-playlist-data.py [--dry-run]
"""

import argparse
import json
import os
import subprocess
import urllib.request
from pathlib import Path
from urllib.parse import urlparse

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


def aws(env, *args, check=True):
    return subprocess.run(["aws", *args, "--endpoint-url", ENDPOINT, "--region", REGION],
                          env=env, capture_output=True, text=True, check=check)


def public_ok(url, size):
    request = urllib.request.Request(url, method="HEAD")
    with urllib.request.urlopen(request, timeout=30) as response:
        return response.status == 200 and int(response.headers.get("Content-Length", -1)) == size


def fetch_current_playlist():
    try:
        with urllib.request.urlopen(f"{PUBLIC_BASE}/playlist.json", timeout=30) as response:
            tracks = json.loads(response.read())
            return tracks if isinstance(tracks, list) else []
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return []
        raise


def upload_bytes(env, data, key, content_type, dry_run):
    url = f"{PUBLIC_BASE}/{key}"
    if dry_run:
        print(f"would put {key} ({len(data)} bytes)")
        return
    tmp = ROOT / f".tmp-{key.replace('/', '-')}"
    tmp.write_bytes(data)
    try:
        aws(env, "s3", "cp", str(tmp), f"s3://{BUCKET}/{key}", "--only-show-errors",
            "--content-type", content_type, "--cache-control", CACHE_CONTROL)
    finally:
        tmp.unlink(missing_ok=True)
    if not public_ok(url, len(data)):
        raise RuntimeError(f"public HEAD check failed for {key}")
    print(f"put {url}")


def upload_file(env, path, key, content_type, dry_run):
    upload_bytes(env, path.read_bytes(), key, content_type, dry_run)


def lyrics_key(pointer):
    """Extracts 'lyrics/<file>.txt' from an absolute media bucket URL."""
    path = urlparse(pointer).path.lstrip("/")
    return path if path.startswith("lyrics/") and path.endswith(".txt") else None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    legacy_tracks = json.loads((SOURCE_DIR / "playlist.json").read_text(encoding="utf-8"))
    merged = {track["id"]: track for track in fetch_current_playlist()}
    merged.update({track["id"]: track for track in legacy_tracks})

    env = None if args.dry_run else scw_env()
    playlist_bytes = (json.dumps(list(merged.values()), indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    upload_bytes(env, playlist_bytes, "playlist.json", "application/json; charset=utf-8", args.dry_run)

    uploaded = 0
    for track in legacy_tracks:
        key = lyrics_key((track.get("lyrics") or "").strip())
        if not key:
            continue
        upload_file(env, SOURCE_DIR / key, key, "text/plain; charset=utf-8", args.dry_run)
        uploaded += 1

    print(f"{'Would publish' if args.dry_run else 'Published'} playlist.json ({len(merged)} tracks total) and {uploaded} lyrics files.")


if __name__ == "__main__":
    main()
