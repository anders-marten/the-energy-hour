// The covers' real width and height, read from the start of each file while
// the site is built: the playlist does not say them. They end up in the track
// pages' Open Graph tags and JSON-LD. A cover that cannot be read is left out
// (the page then names no size), so a slow media host never stops a build.

const HEADER_BYTES = 65536;
const TIMEOUT_MS = 10000;
const CONCURRENCY = 8;

/** Width and height of a JPEG or PNG from its first bytes, or null. */
function imageSize(buffer) {
  if (buffer.length >= 24 && buffer.readUInt32BE(0) === 0x89504e47) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (buffer.length < 4 || buffer.readUInt16BE(0) !== 0xffd8) return null;
  let offset = 2;
  while (offset + 9 <= buffer.length) {
    if (buffer[offset] !== 0xff) return null;
    const marker = buffer[offset + 1];
    // 0xff can be repeated as padding before a marker.
    if (marker === 0xff) { offset += 1; continue; }
    // The start-of-frame markers hold the size (C4, C8 and CC are others).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
    }
    offset += 2 + buffer.readUInt16BE(offset + 2);
  }
  return null;
}

async function fetchImageSize(url) {
  const response = await fetch(url, {
    headers: { Range: `bytes=0-${HEADER_BYTES - 1}` },
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const size = imageSize(Buffer.from(await response.arrayBuffer()));
  if (!size?.width || !size.height) throw new Error("no size found in the file");
  return size;
}

/** Map from cover URL to { width, height }, for the covers that can be read. */
async function coverSizes(urls, read = fetchImageSize) {
  const sizes = new Map();
  const queue = [...new Set(urls)].filter((url) => /^https?:\/\//.test(url || ""));
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length) {
      const url = queue.shift();
      try {
        sizes.set(url, await read(url));
      } catch (error) {
        console.warn(`Could not read the size of ${url}: ${error.message}`);
      }
    }
  }));
  return sizes;
}

module.exports = { imageSize, coverSizes };
