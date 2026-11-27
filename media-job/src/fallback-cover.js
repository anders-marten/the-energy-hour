import sharp from "sharp";

const CANVAS_SIZE = 1200;
const MAX_LINES = 4;
const HORIZONTAL_MARGIN = 120;
const MAX_TEXT_WIDTH = CANVAS_SIZE - HORIZONTAL_MARGIN * 2;
// Rough average glyph width for the chosen sans-serif font, as a fraction
// of font-size. Good enough for layout since this is a text-on-gradient
// placeholder, not pixel-perfect typesetting.
const AVG_CHAR_WIDTH_RATIO = 0.56;
const LINE_HEIGHT_RATIO = 1.25;

function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function wrapToLines(title, fontSize) {
  const maxChars = Math.max(1, Math.floor(MAX_TEXT_WIDTH / (fontSize * AVG_CHAR_WIDTH_RATIO)));
  const words = title.split(/\s+/).filter(Boolean);
  const lines = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length > maxChars && current) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Lays the title out at the largest font size (within a fixed range) that
 * fits MAX_LINES lines inside the canvas, shrinking the font until it does.
 * Falls back to truncating the last line with an ellipsis rather than
 * overflowing the canvas.
 */
function layoutTitle(title) {
  for (let fontSize = 96; fontSize >= 36; fontSize -= 4) {
    const lines = wrapToLines(title, fontSize);
    if (lines.length <= MAX_LINES) return { lines, fontSize };
  }
  const fontSize = 36;
  const lines = wrapToLines(title, fontSize).slice(0, MAX_LINES);
  const last = lines[MAX_LINES - 1];
  if (last && last.length > 3) lines[MAX_LINES - 1] = `${last.slice(0, -3).trimEnd()}…`;
  return { lines, fontSize };
}

/**
 * Generates a placeholder cover for tracks uploaded without one: the title
 * centered on a dark blue gradient, per docs/TRACK_UPLOAD_PLAN.md. See
 * GitHub issue #1 for replacing this with a generated image later.
 */
export async function generateFallbackCover(title) {
  const { lines, fontSize } = layoutTitle(title || "");
  const lineHeight = fontSize * LINE_HEIGHT_RATIO;
  const totalHeight = lines.length * lineHeight;
  const startY = CANVAS_SIZE / 2 - totalHeight / 2 + lineHeight / 2;

  const textElements = lines
    .map((line, index) => `<text x="${CANVAS_SIZE / 2}" y="${startY + index * lineHeight}" font-family="sans-serif" font-size="${fontSize}" font-weight="600" fill="#f5f7ff" text-anchor="middle" dominant-baseline="middle">${escapeXml(line)}</text>`)
    .join("\n      ");

  const svg = `
    <svg width="${CANVAS_SIZE}" height="${CANVAS_SIZE}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#0a1a3a"/>
          <stop offset="100%" stop-color="#1e3a6e"/>
        </linearGradient>
      </defs>
      <rect width="${CANVAS_SIZE}" height="${CANVAS_SIZE}" fill="url(#bg)"/>
      ${textElements}
    </svg>
  `;

  return sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
}
