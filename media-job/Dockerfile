# Serverless Job image: Node for orchestration, ffmpeg for audio encoding.
# Replaces macOS-only afconvert (see scripts/encode-audio.py) with a
# Linux-compatible encoder, per docs/TRACK_UPLOAD_PLAN.md.

# ffmpeg is built here with Fraunhofer's AAC encoder (libfdk_aac): ffmpeg's
# own AAC encoder adds erratic true peaks of 2-4 dB that the loudness
# normalisation then has to give back (see media-job/src/loudness.js).
# --enable-nonfree makes the binary non-redistributable: it lives only in
# this project's private registry.
FROM node:24-alpine AS ffmpeg
ARG FFMPEG_VERSION=9.1
ARG FFMPEG_SHA256=1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433
RUN apk add --no-cache build-base nasm pkgconf fdk-aac-dev zlib-dev curl xz
WORKDIR /build
RUN curl -fsSLo ffmpeg.tar.xz "https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz" \
 && echo "${FFMPEG_SHA256}  ffmpeg.tar.xz" | sha256sum -c - \
 && tar -xJf ffmpeg.tar.xz --strip-components=1 \
 && ./configure --prefix=/opt/ffmpeg --disable-debug --disable-doc --disable-ffplay \
      --disable-network --disable-avdevice --disable-autodetect \
      --enable-zlib --enable-libfdk-aac --enable-nonfree \
 && make -j"$(nproc)" \
 && make install

FROM node:24-alpine

RUN apk add --no-cache fdk-aac zlib
COPY --from=ffmpeg /opt/ffmpeg/bin/ffmpeg /opt/ffmpeg/bin/ffprobe /usr/local/bin/

WORKDIR /app
COPY media-job/package.json media-job/package-lock.json ./
RUN npm ci --omit=dev
COPY media-job/src ./src
COPY scripts/track-page.js scripts/site-content.js scripts/site-location.js scripts/artist-media.mjs ./src/
# site-content.js reads the artist configuration from ../artists.
COPY artists ./artists

ENTRYPOINT ["node", "src/handler.js"]
