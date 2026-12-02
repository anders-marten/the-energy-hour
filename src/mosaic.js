// Cover mosaic layout, shared by the Trakks homepage (inlined into its static
// page by admin/scripts/build-trakks-directory.js) and the artist pages
// (imported by src/app.js). Pure functions only: no DOM access.
//
// The mosaic is a set of bands, each two rows tall. A band column holds either
// one big tile (two units wide, the full band tall) or two stacked square
// tiles. Tiles are cut along shared lines, so neighbours meet without gaps:
// column edges lean in a herringbone (the lean flips between the upper and the
// lower row), and row seams are a shallow zigzag with a vertex every unit.
//
// A track can be "open": the one that is playing. It unfolds in place into a
// big tile showing its cover, text and controls, and it is then the only big
// tile, so the eye goes straight to it.

export const MOSAIC = {
  verticalDegrees: 5,
  horizontalDegrees: 5,
  newWeight: 10,
  newDays: 120
};

const DAY = 864e5;

/** A track is new for newDays after its release date. Undated tracks count as
 *  new when they are the latest in their artist's playlist. */
export function isNew(track, now) {
  if (track.date) {
    const released = Date.parse(track.date);
    return Number.isFinite(released) && now - released <= MOSAIC.newDays * DAY;
  }
  return Boolean(track.latest);
}

/** Weighted random order (Efraimidis–Spirakis): new tracks are newWeight
 *  times as likely to come first. */
export function weightedOrder(tracks, now, random = Math.random) {
  return tracks
    .map((track) => ({ track, key: random() ** (1 / (isNew(track, now) ? MOSAIC.newWeight : 1)) }))
    .sort((a, b) => b.key - a.key)
    .map((entry) => entry.track);
}

export function unitsFor(width) {
  if (width < 600) return 2;
  if (width < 1000) return 4;
  if (width < 1600) return 6;
  return 8;
}

// On a phone a big tile fills the whole width and has no neighbour to be cut
// against, so with nothing open only the first band gets one, as a hero.
function bigCap(units, bandIndex) {
  return units === 2 ? (bandIndex === 0 ? 1 : 0) : Math.floor(units / 3);
}

/**
 * Packs tracks into bands. With `openId`, only that track gets a big tile and
 * it keeps its place in the order: when its band has a single unit left, that
 * column is filled with the following tracks first. Without it, new tracks
 * get the big tiles.
 */
export function pack(order, units, now, openId = null) {
  const list = order.slice();
  const opened = openId !== null && list.some((track) => track.id === openId);
  const wantsBig = (track) => opened ? track.id === openId : isNew(track, now);
  const bands = [];
  // The phone hero is the first new track in the order, if there is one.
  if (!opened && units === 2) {
    const firstNew = list.findIndex((track) => isNew(track, now));
    if (firstNew > 0) list.unshift(...list.splice(firstNew, 1));
  }
  // Covers that come after the open one at the very end, so that no empty
  // place is left above it.
  let rest = [];
  while (list.length) {
    const cols = [];
    const cap = opened ? 1 : bigCap(units, bands.length);
    let used = 0;
    let bigs = 0;
    while (used < units && list.length) {
      if (wantsBig(list[0]) && units - used >= 2 && bigs < cap) {
        cols.push({ w: 2, tiles: [{ track: list.shift(), span: "full", big: true, open: opened }] });
        used += 2;
        bigs += 1;
        continue;
      }
      // An open track that does not fit here waits for the next band.
      const takeSmall = () => {
        const index = list.findIndex((track) => !(opened && track.id === openId));
        return index >= 0 ? list.splice(index, 1)[0] : null;
      };
      const track = opened && list[0].id === openId ? takeSmall() : list.shift();
      if (!track) {
        // Only the open track is left and it needs two columns. Rather than
        // unfold in a narrow one, it takes the place of the band's last
        // columns, which move on to a band of their own. So the band above
        // the open cover stays full and the empty places come last.
        if (units - used < 2 && used > 0) {
          const moved = [];
          while (units - used < 2) {
            const col = cols.pop();
            used -= col.w;
            moved.unshift(col);
          }
          cols.push({ w: 2, tiles: [{ track: list.shift(), span: "full", big: true, open: opened }] });
          used += 2;
          rest = [...moved, ...rest];
          continue;
        }
        cols.push({ w: 1, tiles: [{ track: list.shift(), span: "full", open: opened }] });
        used += 1;
        continue;
      }
      // Pair with the next track that would not get a big tile of its own.
      let partnerIndex = list.findIndex((other) => !wantsBig(other));
      if (partnerIndex < 0) partnerIndex = opened ? -1 : (list.length ? 0 : -1);
      const partner = partnerIndex >= 0 ? list.splice(partnerIndex, 1)[0] : null;
      if (!partner && opened && list.length === 1 && list[0].id === openId) {
        rest.push({ w: 1, tiles: [{ track, span: "top" }] });
        continue;
      }
      cols.push({
        w: 1,
        tiles: partner
          ? [{ track, span: "top" }, { track: partner, span: "bottom" }]
          // Without a partner the cover keeps its size; the place under it
          // stays empty, a transparent cover.
          : [{ track, span: "top" }]
      });
      used += 1;
    }
    bands.push({ cols, used });
  }
  const last = bands.at(-1);
  while (last && rest.length && last.used + rest[0].w <= units) {
    const col = rest.shift();
    last.cols.push(col);
    last.used += col.w;
  }
  if (rest.length) bands.push({ cols: rest, used: rest.reduce((sum, col) => sum + col.w, 0) });
  return bands;
}

const rad = (degrees) => degrees * Math.PI / 180;

/** Returns the mosaic height and, for every tile, its bounding box, its
 *  clip polygon (relative to the box) and the insets that keep its text and
 *  badge inside the cut edges. `openHeight` scales the band of an open tile
 *  that fills the whole width (on a phone), so it does not take the screen. */
export function layout(bands, width, units, { openHeight = 1 } = {}) {
  const unit = width / units;
  const h = unit;
  const H = 2 * h;
  const lean = Math.tan(rad(MOSAIC.verticalDegrees));
  const amp = Math.tan(rad(MOSAIC.horizontalDegrees)) * unit / 2;
  const lastSeam = bands.length * 2;
  // Where each row seam lies: bands are 2h tall, except a lone open tile's.
  const rows = [0];
  for (const band of bands) {
    const alone = band.cols.length === 1 && band.cols[0].w === units && band.cols[0].tiles[0]?.open;
    const bandHeight = alone ? H * openHeight : H;
    const top = rows[rows.length - 1];
    rows.push(top + bandHeight / 2, top + bandHeight);
  }

  // Row seam j: a zigzag across the full width, straight at the outer edges.
  const seam = (j) => (j === 0 || j === lastSeam) ? () => rows[j] : (x) => {
    const m = Math.floor(x / unit);
    const f = x / unit - m;
    const s = (i) => ((i + j) % 2 ? 1 : -1) * amp;
    return rows[j] + s(m) + (s(m + 1) - s(m)) * f;
  };
  // Where a column edge x = V(y) crosses a seam y = S(x). Both slopes are far
  // below 1, so fixed-point iteration converges in a few steps.
  const meet = (V, S) => {
    let y = S(V(S(0)));
    for (let i = 0; i < 16; i += 1) y = S(V(y));
    return [V(y), y];
  };

  const tiles = [];
  bands.forEach((band, bandIndex) => {
    const middle = rows[2 * bandIndex + 1];
    // A last band that is not full keeps the covers' size and leaves the rest
    // of the width empty; where it ends, its edge is slanted like the others.
    const X = [0];
    band.cols.forEach((col) => X.push(X[X.length - 1] + col.w * unit));
    const n = band.cols.length;
    const edge = (k) => (k === 0 || (k === n && X[n] >= width - 1e-6))
      ? () => X[k]
      : (y) => X[k] + lean * (Math.abs(y - middle) - h / 2);

    band.cols.forEach((col, colIndex) => {
      const L = edge(colIndex);
      const R = edge(colIndex + 1);
      for (const tile of col.tiles) {
        const [j0, j1] = tile.span === "top" ? [2 * bandIndex, 2 * bandIndex + 1]
          : tile.span === "bottom" ? [2 * bandIndex + 1, 2 * bandIndex + 2]
            : [2 * bandIndex, 2 * bandIndex + 2];
        const T = seam(j0);
        const B = seam(j1);
        const TL = meet(L, T);
        const TR = meet(R, T);
        const BR = meet(R, B);
        const BL = meet(L, B);
        const vertices = (a, b) => {
          const xs = [];
          for (let m = Math.ceil(a / unit + 1e-6); m * unit < b - 1e-6; m += 1) xs.push(m * unit);
          return xs;
        };
        const topPoints = [TL, ...vertices(TL[0], TR[0]).map((x) => [x, T(x)]), TR];
        const bottomPoints = [BR, ...vertices(BL[0], BR[0]).reverse().map((x) => [x, B(x)]), BL];
        const kinked = (a, b) => a[1] < middle && middle < b[1];
        const rightPoints = kinked(TR, BR) ? [[R(middle), middle]] : [];
        const leftPoints = kinked(TL, BL) ? [[L(middle), middle]] : [];
        const points = [...topPoints, ...rightPoints, ...bottomPoints, ...leftPoints];

        const minX = Math.min(...points.map((p) => p[0]));
        const maxX = Math.max(...points.map((p) => p[0]));
        const minY = Math.min(...points.map((p) => p[1]));
        const maxY = Math.max(...points.map((p) => p[1]));

        // The open tile carries title, teaser, waveform and buttons.
        const textHeight = tile.open ? 230 : tile.big ? 120 : 78;
        const bottomHigh = Math.min(...bottomPoints.map((p) => p[1]));
        const zone = [bottomHigh - textHeight, maxY];
        if (bottomHigh - textHeight < middle && middle < maxY) zone.push(middle);
        const topLow = Math.max(...topPoints.map((p) => p[1]));

        tiles.push({
          track: tile.track,
          big: Boolean(tile.big),
          open: Boolean(tile.open),
          box: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
          polygon: points.map(([x, y]) => [x - minX, y - minY]),
          insets: {
            left: Math.max(...zone.map(L)) - minX + 12,
            right: maxX - Math.min(...zone.map(R)) + 10,
            bottom: maxY - bottomHigh + 11,
            badgeTop: topLow - minY + 10,
            badgeLeft: Math.max(L(topLow), L(topLow + 26)) - minX + 12
          }
        });
      }
    });
  });
  // When the last band has only top covers, the mosaic ends under them.
  const height = tiles.length ? Math.min(rows[lastSeam], Math.max(...tiles.map((tile) => tile.box.y + tile.box.h))) : 0;
  return { height, tiles };
}

/** CSS for a tile's box and clip path. */
export function tileStyle({ box, polygon }) {
  return `left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px;` +
    `clip-path:polygon(${polygon.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(",")})`;
}

/** Bar heights (0–1) for a waveform of `bars` bars: the mean energy over each
 *  bar's stretch of the track. */
export function waveBars(energy, bars) {
  const perBar = energy.length / bars;
  const heights = [];
  for (let bar = 0; bar < bars; bar += 1) {
    const start = Math.floor(bar * perBar);
    const end = Math.max(start + 1, Math.min(energy.length, Math.ceil((bar + 1) * perBar)));
    let sum = 0;
    for (let i = start; i < end; i += 1) sum += energy[i];
    heights.push(sum / (end - start) / 255);
  }
  return heights;
}

/**
 * Whether the player panel should step aside: while the open tile's controls
 * (its lowest `controls` pixels) are on screen, the panel would only repeat
 * them. `top` and `bottom` are the tile's edges relative to the viewport.
 */
export function controlsOnScreen({ top, bottom }, viewportTop, viewportBottom, controls = 150) {
  return bottom - controls > viewportTop && bottom - 40 < viewportBottom && bottom > top;
}
