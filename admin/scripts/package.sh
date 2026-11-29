#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf dist && mkdir -p dist/bundle
cp package.json package-lock.json dist/bundle/
cp -R src public dist/bundle/
(mkdir -p dist/bundle/src && cp ../scripts/track-page.js ../scripts/site-content.js ../scripts/site-location.js dist/bundle/src/)
cp ../scripts/artist-media.mjs dist/bundle/src/
# site-content.js reads the artist configuration from ../artists.
cp -R ../artists dist/bundle/
(cd dist/bundle && npm ci --omit=dev --ignore-scripts --silent)
find dist/bundle -exec touch -h -t 202601010000 {} +
(cd dist/bundle && find . -type f | LC_ALL=C sort | zip -X -q ../function.zip -@)
rm -rf dist/bundle
echo "dist/function.zip $(shasum -a 256 dist/function.zip | cut -d' ' -f1)"
