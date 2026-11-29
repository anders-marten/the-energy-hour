# Serverless Job image: Node for orchestration, ffmpeg for audio encoding.
# Replaces macOS-only afconvert (see scripts/encode-audio.py) with a
# Linux-compatible encoder, per docs/TRACK_UPLOAD_PLAN.md.
FROM node:24-alpine

RUN apk add --no-cache ffmpeg

WORKDIR /app
COPY media-job/package.json media-job/package-lock.json ./
RUN npm ci --omit=dev
COPY media-job/src ./src
COPY scripts/track-page.js scripts/site-content.js scripts/site-location.js scripts/artist-media.mjs ./src/
# site-content.js reads the artist configuration from ../artists.
COPY artists ./artists

ENTRYPOINT ["node", "src/handler.js"]
