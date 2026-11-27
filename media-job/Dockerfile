# Serverless Job image: Node for orchestration, ffmpeg for audio encoding.
# Replaces macOS-only afconvert (see scripts/encode-audio.py) with a
# Linux-compatible encoder, per docs/TRACK_UPLOAD_PLAN.md.
FROM node:24-alpine

RUN apk add --no-cache ffmpeg

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src

ENTRYPOINT ["node", "src/handler.js"]
