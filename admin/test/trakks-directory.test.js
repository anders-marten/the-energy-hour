import test from "node:test";
import assert from "node:assert/strict";
import { isNew, weightedOrder, keepTogether, linkedGroups, pack, layout, unitsFor, MOSAIC, waveBars, controlsOnScreen } from "../../src/mosaic.js";
import { formatTime, lockScreenControls, resumeStalled, shareMode } from "../scripts/trakks-mosaic.js";
import { nextTelling, phraseAt, pictureFor, readingTime, sceneCuts, sceneMoves, sceneView, songColour, storyPhrases, sungAt, sungLines } from "../scripts/trakks-scene.js";
import { lyricLines } from "../public/lyric-times.js";
import { normalizeTracks, renderDirectoryPage, fetchArtistTracks, DEFAULT_ACCENT } from "../scripts/trakks-directory-page.js";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const MEDIA = "https://media.example.com";

function seeded(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

function makeTracks(count, newCount) {
  return Array.from({ length: count }, (_, i) => ({
    id: `t${i}`,
    title: `Track ${i}`,
    artist: i % 3 ? "A" : "B",
    date: i < newCount ? "2026-11-20" : "2025-01-01",
    latest: false
  }));
}

function inside([px, py], polygon) {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

test("a track is new within the window, or when it is an undated latest track", () => {
  assert.equal(isNew({ date: "2026-11-20" }, NOW), true);
  assert.equal(isNew({ date: "2026-01-01" }, NOW), false);
  assert.equal(isNew({ date: null, latest: true }, NOW), true);
  assert.equal(isNew({ date: null, latest: false }, NOW), false);
  assert.equal(isNew({ date: "not a date" }, NOW), false);
});

test("weighted order keeps every track and favours new ones", () => {
  const tracks = makeTracks(60, 6);
  let newInTopTen = 0;
  for (let seed = 1; seed <= 200; seed += 1) {
    const order = weightedOrder(tracks, NOW, seeded(seed));
    assert.deepEqual(order.map((t) => t.id).sort(), tracks.map((t) => t.id).sort());
    newInTopTen += order.slice(0, 10).filter((t) => isNew(t, NOW)).length;
  }
  // Without weighting about one in ten would be new; with weight 10 far more.
  assert.ok(newInTopTen / 200 > 3, `only ${newInTopTen / 200} new tracks in the top ten on average`);
});

test("packing places every track once and gives big tiles only to new tracks", () => {
  const tracks = makeTracks(66, 7);
  for (const units of [2, 4, 6, 8]) {
    const bands = pack(weightedOrder(tracks, NOW, seeded(units)), units, NOW);
    const placed = bands.flatMap((band) => band.cols.flatMap((col) => col.tiles));
    assert.equal(placed.length, tracks.length);
    assert.equal(new Set(placed.map((tile) => tile.track.id)).size, tracks.length);
    for (const tile of placed.filter((t) => t.big)) assert.ok(isNew(tile.track, NOW));
    bands.forEach((band, index) => {
      assert.ok(band.used <= units);
      if (units === 2 && index > 0) assert.ok(band.cols.every((col) => col.w === 1), "only the first phone band has a big tile");
    });
  }
});

test("a phone opens with a new track as a full-width hero", () => {
  const tracks = makeTracks(20, 3);
  const order = [...tracks.slice(3), ...tracks.slice(0, 3)]; // new tracks last
  const [first] = pack(order, 2, NOW);
  assert.equal(first.cols.length, 1);
  assert.equal(first.cols[0].tiles[0].big, true);
  assert.equal(first.cols[0].tiles[0].track.id, "t0");
});

test("an open track unfolds in place and is the only big tile", () => {
  const tracks = makeTracks(30, 6);
  for (const units of [2, 4, 6]) {
    for (const openIndex of [0, 1, 7, 13, 29]) {
      const openId = `t${openIndex}`;
      const bands = pack(tracks, units, NOW, openId);
      const placed = bands.flatMap((band) => band.cols.flatMap((col) => col.tiles));
      assert.equal(placed.length, tracks.length);
      assert.equal(new Set(placed.map((tile) => tile.track.id)).size, tracks.length);
      const bigs = placed.filter((tile) => tile.big);
      assert.ok(bigs.length <= 1);
      assert.ok(bigs.every((tile) => tile.track.id === openId && tile.open));
      // It stays near its place in the order: no more than one band later.
      const bandOf = bands.findIndex((band) => band.cols.some((col) => col.tiles.some((tile) => tile.track.id === openId)));
      const naturalBand = Math.floor(openIndex / (units * 2));
      assert.ok(bandOf <= naturalBand + 1, `units ${units}, open ${openIndex}: band ${bandOf}`);
    }
  }
  // An unknown open id packs as if nothing were open.
  assert.deepEqual(pack(tracks, 6, NOW, "missing"), pack(tracks, 6, NOW));
});

test("linked tracks follow the first of them in the order", () => {
  const tracks = makeTracks(8, 0);
  tracks[1].remixOf = "t6";
  tracks[4].remixOf = "t1";
  tracks[3].remixOf = "elsewhere";
  assert.deepEqual(keepTogether(tracks).map(({ id }) => id), ["t0", "t1", "t4", "t6", "t2", "t3", "t5", "t7"]);
  // Two tracks linked to one that is not here belong together; a single one
  // is in no group, and tracks may point at each other.
  tracks[7].remixOf = "elsewhere";
  tracks[6].remixOf = "t1";
  const groups = linkedGroups(tracks);
  assert.equal(groups.get("t3"), groups.get("t7"));
  assert.equal(groups.has("t0"), false);
  assert.equal(new Set(["t1", "t4", "t6"].map((id) => groups.get(id))).size, 1);
});

test("a group of linked tracks stays in one band, or around the open cover on a phone", () => {
  const tracks = makeTracks(30, 0);
  for (const [from, to] of [[3, 20], [8, 9], [21, 9], [14, 28]]) tracks[from].remixOf = `t${to}`;
  const order = keepTogether(tracks);
  const groups = linkedGroups(order);
  for (const units of [2, 4, 6, 8]) {
    for (const openId of order.map(({ id }) => id)) {
      const bands = pack(order, units, NOW, openId);
      const where = `units ${units}, open ${openId}`;
      assert.equal(new Set(bands.flatMap((band) => band.cols.flatMap((col) => col.tiles.map(({ track }) => track.id)))).size, 30, where);
      const bandOf = (id) => bands.findIndex((band) => band.cols.some((col) => col.tiles.some(({ track }) => track.id === id)));
      for (const key of new Set(groups.values())) {
        const ids = order.map(({ id }) => id).filter((id) => groups.get(id) === key);
        if (units === 2 && ids.includes(openId)) {
          // The open cover fills the width; the others are right below it.
          for (const id of ids) assert.equal(bandOf(id), bandOf(openId) + (id === openId ? 0 : 1), where);
        } else assert.equal(new Set(ids.map(bandOf)).size, 1, `${where}: ${ids}`);
      }
      // No empty place above the open cover.
      for (const band of bands.slice(0, bandOf(openId))) {
        assert.equal(band.used, units, where);
        assert.ok(band.cols.every((col) => col.tiles.length === 2 || col.tiles[0].span === "full"), where);
      }
    }
  }
});

test("the last covers lie side by side and the mosaic ends under them", () => {
  const spans = (count, units, openId) => pack(makeTracks(count, 0), units, NOW, openId).at(-1).cols.map((col) => col.tiles.map((tile) => tile.span));
  // Seven tracks on a phone: the open one, four, and two in the last row.
  assert.deepEqual(spans(7, 2, "t0"), [["top"], ["top"]]);
  assert.deepEqual(spans(4, 6), [["top"], ["top"], ["top"], ["top"]]);
  assert.deepEqual(spans(5, 4), [["top", "bottom"], ["top"], ["top"], ["top"]]);
  // Next to the open cover they fill its height.
  assert.deepEqual(spans(3, 6, "t0"), [["full"], ["top", "bottom"]]);

  const { height, tiles } = layout(pack(makeTracks(7, 0), 2, NOW, "t0"), 375, 2, { openHeight: 0.75 });
  const [left, right] = tiles.slice(-2).map(({ box }) => box);
  assert.ok(right.x > left.x + left.w * 0.8);
  // Both end on the same straight line, the mosaic's lower edge.
  for (const box of [left, right]) assert.ok(Math.abs(box.y + box.h - height) < 1);
});

test("a cover without a partner keeps its size, and the last track unfolds at full size", () => {
  const lone = pack(makeTracks(5, 0), 2, NOW).at(-1).cols;
  assert.deepEqual(lone.map((col) => col.tiles.map((tile) => tile.span)), [["top"]]);
  const { tiles } = layout(pack(makeTracks(5, 0), 2, NOW), 375, 2);
  // It stays a small cover: half the width, half the band's height.
  assert.ok(tiles.at(-1).box.w < 375 * 0.6 && tiles.at(-1).box.h < 375 * 0.6);

  // Wherever the open cover is, it is two columns wide and every band above
  // it is full, so no empty place opens up over it.
  for (const units of [2, 4, 6]) {
    for (let count = 1; count <= 14; count += 1) {
      for (let index = 0; index < count; index += 1) {
        const openId = `t${index}`;
        const bands = pack(makeTracks(count, 0), units, NOW, openId);
        const where = `units ${units}, ${count} tracks, open ${index}`;
        assert.equal(bands.flatMap((band) => band.cols.flatMap((col) => col.tiles)).length, count, where);
        const at = bands.findIndex((band) => band.cols.some((col) => col.tiles.some((tile) => tile.open)));
        assert.equal(bands[at].cols.find((col) => col.tiles.some((tile) => tile.open)).w, 2, where);
        for (const band of bands.slice(0, at)) {
          assert.equal(band.used, units, where);
          assert.ok(band.cols.every((col) => col.tiles.length === 2 || col.tiles[0].span === "full"), where);
        }
      }
    }
  }
});

test("the open tile's layout leaves room for its controls and still tiles without gaps or overlaps", () => {
  const tracks = makeTracks(25, 4);
  for (const width of [375, 1280]) {
    const units = unitsFor(width);
    const { height, tiles } = layout(pack(tracks, units, NOW, "t9"), width, units);
    const open = tiles.find((tile) => tile.open);
    assert.ok(open && open.box.w > width / units * 1.9);
    const shapes = tiles.map((tile) => tile.polygon.map(([x, y]) => [x + tile.box.x, y + tile.box.y]));
    const random = seeded(width);
    // The last band may leave transparent places; every other band is full.
    const full = height - 2.1 * width / units;
    for (let i = 0; i < 2000; i += 1) {
      const point = [random() * width + 0.013, random() * height + 0.017];
      const hits = shapes.filter((shape) => inside(point, shape)).length;
      if (point[1] < full) assert.equal(hits, 1);
      else assert.ok(hits <= 1);
    }
  }
});

test("the player steps aside only while the open tile's controls are on screen", () => {
  assert.equal(controlsOnScreen({ top: 100, bottom: 475 }, 54, 812), true);
  assert.equal(controlsOnScreen({ top: -300, bottom: 120 }, 54, 812), false, "controls scrolled up under the bar");
  assert.equal(controlsOnScreen({ top: 700, bottom: 1075 }, 54, 812), false, "controls still below the screen");
});

test("the tiles cover the mosaic without gaps or overlaps, but for the last band's empty places", () => {
  const tracks = makeTracks(31, 5);
  for (const width of [375, 820, 1280]) {
    const units = unitsFor(width);
    const { height, tiles } = layout(pack(weightedOrder(tracks, NOW, seeded(width)), units, NOW), width, units);
    const shapes = tiles.map((tile) => tile.polygon.map(([x, y]) => [x + tile.box.x, y + tile.box.y]));
    const random = seeded(width + 1);
    const full = height - 2.1 * width / units;
    for (let i = 0; i < 4000; i += 1) {
      const point = [random() * width, random() * height];
      const hits = shapes.filter((shape) => inside(point, shape)).length;
      // A sample can land exactly on a shared edge; anything else is a gap or overlap.
      if (hits !== 1) {
        const nudged = [point[0] + 0.013, point[1] + 0.017];
        const again = shapes.filter((shape) => inside(nudged, shape)).length;
        if (point[1] < full) assert.equal(again, 1, `width ${width}: point ${point.map((v) => v.toFixed(1))} is covered ${hits} times`);
        else assert.ok(again <= 1, `width ${width}: point ${point.map((v) => v.toFixed(1))} is covered ${hits} times`);
      }
    }
  }
});

test("the cuts follow the chosen angles", () => {
  assert.equal(MOSAIC.verticalDegrees, 5);
  assert.equal(MOSAIC.horizontalDegrees, 5);
  assert.equal(MOSAIC.newWeight, 10);
  const { tiles } = layout(pack(makeTracks(8, 0), 2, NOW), 375, 2);
  const unit = 375 / 2;
  const tile = tiles.find((t) => t.box.x === 0 && t.box.y === 0);
  // The outer left edge is straight; the inner edge leans by tan(5°) over half a row.
  const leftXs = tile.polygon.filter(([x]) => x === 0);
  assert.ok(leftXs.length >= 2);
  const rightmost = Math.max(...tile.polygon.map(([x]) => x));
  assert.ok(rightmost > unit && rightmost < unit + Math.tan(5 * Math.PI / 180) * unit, "the inner edge leans past the unit width, but only a little");
});

test("normalizeTracks keeps valid tracks on the media origin and builds deep links", () => {
  const artist = { slug: "funkma", name: "FUNKMA", href: "/funkma/" };
  const warn = console.warn;
  console.warn = () => {};
  try {
    const tracks = normalizeTracks([
      { id: "abc-1", title: " Ny låt ", cover: `${MEDIA}/funkma/c.jpg`, audio: `${MEDIA}/funkma/a.m4a`, release: {} },
      { id: "abc-2", title: "Gammal", cover: `${MEDIA}/funkma/c2.jpg`, audio: `${MEDIA}/funkma/a2.m4a`, release: { date: "2024-03-01" } },
      { id: "evil", title: "Fel värd", cover: "https://elsewhere.example/c.jpg", audio: `${MEDIA}/a.m4a` },
      { id: "bad id!", title: "X", cover: `${MEDIA}/c.jpg`, audio: `${MEDIA}/a.m4a` },
      { id: "plain", title: "Http", cover: `${MEDIA.replace("https", "http")}/c.jpg`, audio: `${MEDIA}/a.m4a` }
    ], artist, MEDIA);
    assert.deepEqual(tracks.map((t) => t.id), ["abc-1", "abc-2"]);
    assert.equal(tracks[0].title, "Ny låt");
    assert.equal(tracks[0].latest, true);
    assert.equal(tracks[0].href, "/funkma/?track=abc-1");
    assert.equal(tracks[1].date, "2024-03-01");
    assert.equal(tracks[1].latest, false);
    assert.equal(tracks[0].accent, DEFAULT_ACCENT);
    assert.equal(tracks[0].energy, null);
    assert.equal(tracks[0].color, null);
  } finally {
    console.warn = warn;
  }
});

test("tracks carry the energy curve, cover colour and artist accent the player uses", () => {
  const artist = { slug: "teh", name: "The Energy Hour", href: "https://the-energy-hour.com/", accent: "#FFA733" };
  const [track] = normalizeTracks([{
    id: "1", title: "Tokyo", cover: `${MEDIA}/c.jpg`, audio: `${MEDIA}/a.m4a`,
    energy: `${MEDIA}/e.json`, color: "#5a2230"
  }], artist, MEDIA);
  assert.equal(track.energy, `${MEDIA}/e.json`);
  assert.equal(track.color, "#5a2230");
  assert.equal(track.accent, "#ffa733");
  const warn = console.warn;
  console.warn = () => {};
  try {
    const [bad] = normalizeTracks([{
      id: "2", title: "X", cover: `${MEDIA}/c.jpg`, audio: `${MEDIA}/a.m4a`,
      energy: "https://elsewhere.example/e.json", color: "red;background:url(x)"
    }], { ...artist, accent: "javascript:alert(1)" }, MEDIA);
    assert.equal(bad.energy, null);
    assert.equal(bad.color, null);
    assert.equal(bad.accent, DEFAULT_ACCENT);
  } finally {
    console.warn = warn;
  }
});

test("the waveform averages energy per bar and times read as m:ss", () => {
  assert.deepEqual(waveBars(Uint8Array.from([0, 255, 255, 255]), 2), [0.5, 1]);
  assert.equal(waveBars(new Uint8Array(1000), 37).length, 37);
  assert.equal(formatTime(0), "0:00");
  assert.equal(formatTime(254.9), "4:14");
  assert.equal(formatTime(Number.NaN), "0:00");
});

test("fetchArtistTracks treats a missing playlist as no tracks and fails on other errors", async () => {
  const artist = { slug: "hjalmar", name: "Hjalmar", href: "/hjalmar/" };
  const respond = (status, body) => async (url) => {
    assert.equal(String(url), `${MEDIA}/hjalmar/playlist.json`);
    return new Response(body, { status });
  };
  assert.deepEqual(await fetchArtistTracks(artist, MEDIA, respond(404, "")), []);
  await assert.rejects(fetchArtistTracks(artist, MEDIA, respond(500, "")), /HTTP 500/);
  await assert.rejects(fetchArtistTracks(artist, MEDIA, respond(200, "{}")), /not a list/);
});

test("the page escapes artist text and embeds track data safely", async () => {
  const html = await renderDirectoryPage([{
    name: "<Band>", tagline: "Rock & roll", href: "/band/",
    tracks: [{ id: "x1", title: "</script><b>", artist: "<Band>", href: "/band/?track=x1",
      cover: `${MEDIA}/c.jpg`, audio: `${MEDIA}/a.m4a`, date: null, latest: true }]
  }]);
  assert.match(html, /&lt;Band&gt;/);
  assert.match(html, /Rock &amp; roll/);
  assert.doesNotMatch(html, /<\/script><b>/);
  const json = html.match(/<script type="application\/json" id="trakks-tracks">([^<]*)<\/script>/)[1];
  assert.equal(JSON.parse(json)[0].title, "</script><b>");
  assert.match(html, /1 spår · 1 artist/);
  assert.doesNotMatch(html, /^export /m, "the inlined mosaic script has no export keywords");
  assert.doesNotMatch(html, /^import /m, "the inlined mosaic script has no import lines");
  assert.match(html, /function layout\(/, "the shared layout is inlined");
});

test("the homepage carries install, share and structured-data tags and a crawlable track index", async () => {
  const { homeSchema, renderSiteFiles, HOME_ASSETS, SITE } = await import("../scripts/trakks-directory-page.js");
  const artists = [
    { slug: "funkma", name: "FUNKMA", tagline: "SweCosmicFunkFlow", href: "/funkma/", tracks: [
      { id: "a1", title: "T Funk", artist: "FUNKMA", href: "/funkma/?track=a1", page: "https://trakks.org/funkma/tracks/t-funk/",
        cover: `${MEDIA}/c.jpg`, audio: `${MEDIA}/a.m4a`, duration: 182, date: "2026-11-20", teaser: "Funk", latest: false }] },
    { slug: "the-energy-hour", name: "The Energy Hour", bio: "From outer space.\n\nMore.", href: "https://the-energy-hour.com/", tracks: [] }
  ];
  const html = await renderDirectoryPage(artists);
  for (const tag of ['rel="manifest" href="/manifest.webmanifest"', 'rel="apple-touch-icon"', 'name="apple-mobile-web-app-capable"',
    'property="og:image" content="https://trakks.org/og-image.jpg"', 'name="twitter:card" content="summary_large_image"', 'type="application/ld+json"']) {
    assert.ok(html.includes(tag), `missing ${tag}`);
  }
  assert.match(html, /<a href="https:\/\/trakks.org\/funkma\/tracks\/t-funk\/">T Funk<\/a>/, "the track index links to the track page");

  const schema = homeSchema(artists);
  const types = schema["@graph"].map((node) => node["@type"]);
  assert.deepEqual([...new Set(types)], ["WebSite", "CollectionPage", "MusicGroup"], "the tracks are described on their own pages");
  const group = JSON.parse(JSON.stringify(schema["@graph"].find((node) => node["@type"] === "MusicGroup")));
  assert.equal(group["@id"], "https://trakks.org/funkma/#artist");
  assert.equal("track" in group, false, "no pointers to tracks the page does not describe");

  const files = renderSiteFiles(artists, "2026-12-01");
  const manifest = JSON.parse(files["manifest.webmanifest"]);
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.display, "standalone");
  assert.ok(manifest.icons.some((icon) => icon.sizes === "512x512" && icon.purpose === "maskable"));
  assert.ok(manifest.icons.every((icon) => HOME_ASSETS.includes(icon.src.slice(1))));
  assert.match(files["robots.txt"], /Sitemap: https:\/\/trakks.org\/sitemap.xml/);
  assert.match(files["robots.txt"], /Sitemap: https:\/\/trakks.org\/funkma\/sitemap.xml/);
  assert.doesNotMatch(files["robots.txt"], /the-energy-hour.com/, "other hosts' sitemaps are not listed");
  assert.match(files["sitemap.xml"], /<loc>https:\/\/trakks.org\/<\/loc>/);
  assert.match(files["sitemap.xml"], /<loc>https:\/\/trakks.org\/funkma\/<\/loc>/);
  assert.match(files["llms.txt"], /^# Trakks/);
  assert.match(files["llms.txt"], /\[T Funk\]\(https:\/\/trakks.org\/funkma\/tracks\/t-funk\/\): Funk \(2026-11-20\)/);
  assert.equal(SITE, "https://trakks.org/");
});

test("the homepage is a page of its own: a few tracks per artist, no teasers, and words about Trakks", async () => {
  const { artistSchema } = await import("../scripts/trakks-directory-page.js");
  const artist = { slug: "funkma", name: "FUNKMA", href: "/funkma/" };
  artist.tracks = normalizeTracks(Array.from({ length: 7 }, (_, index) => ({
    id: `${index}`, slug: `song-${index}`, title: `Song ${index}`, teaser: `Teaser ${index}`, cover: `${MEDIA}/${index}.jpg`, audio: `${MEDIA}/${index}.m4a`
  })), artist, MEDIA);
  const index = (page) => page.slice(page.indexOf('<section class="catalog"'), page.indexOf('<section class="artist-links"'));

  const home = await renderDirectoryPage([artist]);
  assert.equal(index(home).match(/<li>/g).length, 5);
  assert.doesNotMatch(index(home), /Song 5|Teaser/);
  assert.match(index(home), /<p class="catalog-more"><a href="\/funkma\/">Alla 7 spår av FUNKMA<\/a><\/p>/);
  assert.match(home, /<section class="about-trakks"[^>]*>\s*<h2 id="about-heading">Om Trakks<\/h2>/);

  const own = await renderDirectoryPage([artist], "funkma");
  assert.equal(index(own).match(/<li/g).length, 7, "the artist's page still lists every track");
  assert.match(index(own), /Song 6<\/a> <span>Teaser 6<\/span>/);
  assert.doesNotMatch(own, /<section class="about-trakks"|<p class="catalog-more"/);
  assert.equal(artistSchema(artist)["@graph"].filter((node) => node["@type"] === "MusicRecording").length, 7);
});

test("every home asset and font the build copies exists, and the page loads the fonts from the root", async () => {
  const { HOME_ASSETS, HOME_FONTS } = await import("../scripts/trakks-directory-page.js");
  const { access } = await import("node:fs/promises");
  for (const name of HOME_ASSETS) await access(new URL(`../trakks-home/${name}`, import.meta.url));
  for (const name of HOME_FONTS) await access(new URL(`../../src/fonts/${name}`, import.meta.url));
  const html = await renderDirectoryPage([]);
  for (const name of HOME_FONTS) assert.ok(html.includes(`url("/${name}")`), `no @font-face for ${name}`);
  assert.match(html, /<h1 class="wordmark"><svg role="img" aria-label="Trakks"[^>]*>.*?<\/svg><\/h1>/);
  assert.doesNotMatch(html, /fonts\.googleapis|Georgia/, "no third-party fonts and no Georgia");
});

test("the page and manifest use the icons' own names, and the deploy publishes every icon", async () => {
  const { HOME_ICONS, renderSiteFiles } = await import("../scripts/trakks-directory-page.js");
  const { readFile } = await import("node:fs/promises");
  const html = await renderDirectoryPage([]);
  assert.match(html, /<link rel="apple-touch-icon" href="\/trakks-shards-apple-touch-icon\.png" sizes="180x180">/);
  const manifest = JSON.parse(renderSiteFiles([], "2026-12-02")["manifest.webmanifest"]);
  assert.ok(manifest.icons.every((icon) => /^\/trakks-shards-icon-/.test(icon.src)), "the manifest icons have new names");
  const workflow = await readFile(new URL("../../.github/workflows/deploy.yml", import.meta.url), "utf8");
  for (const name of HOME_ICONS) assert.ok(workflow.includes(name), `the deploy does not publish ${name}`);
});

test("an artist's page is the homepage with that artist chosen", async () => {
  const { artistSchema, renderSiteFiles } = await import("../scripts/trakks-directory-page.js");
  const teh = { slug: "the-energy-hour", name: "The Energy Hour", bio: "From outer space.\n\nMore.",
    href: "/the-energy-hour/", genres: ["Electronic"], person: "Anders Mårtén", location: "Stockholm, Sweden",
    links: ["https://musicbrainz.org/artist/c4079535-c5f4-44b2-92fa-196476d36ce9", "javascript:alert(1)"] };
  teh.tracks = normalizeTracks([{ id: "1", slug: "tokyo", title: "Tokyo", cover: `${MEDIA}/t.jpg`, audio: `${MEDIA}/t.m4a`, release: { date: "2026-11-28" } }], teh, MEDIA);
  const funkma = { slug: "funkma", name: "FUNKMA", tagline: "Funk", href: "/funkma/", site: "/funkma/" };
  funkma.tracks = normalizeTracks([{ id: "2", slug: "t-funk", title: "T Funk", cover: `${MEDIA}/f.jpg`, audio: `${MEDIA}/f.m4a`, release: { date: "2026-10-01" } }], funkma, MEDIA);
  const artists = [funkma, teh];

  assert.equal(teh.tracks[0].page, "https://trakks.org/the-energy-hour/tracks/tokyo/");
  const html = await renderDirectoryPage(artists, "the-energy-hour");
  assert.match(html, /<link rel="canonical" href="https:\/\/trakks.org\/the-energy-hour\/">/);
  assert.match(html, /<title>The Energy Hour – musik, berättelser och låttexter \| Trakks<\/title>/);
  assert.match(html, /<meta name="description" content="From outer space. 1 spår med berättelser och låttexter på Trakks.">/,
    "the artist's own words lead the description");
  assert.match(html, /<body data-artist="the-energy-hour"/);
  assert.match(html, /<h1 class="artist-name">The Energy Hour<\/h1>/, "the artist's name is the page heading");
  assert.match(html, /<p class="wordmark">/, "the wordmark is not a second h1");
  assert.match(html, /<p class="bar-artist">The Energy Hour<\/p>/);
  assert.match(html, /<a class="drawer-row" href="\/the-energy-hour\/" data-artist="the-energy-hour" aria-current="page">/);
  assert.match(html, /<section class="catalog-artist" data-artist="the-energy-hour">/);
  // The page is about its own artist: no other artist's head or track links
  // are in the HTML (the script builds them from the data on a switch).
  assert.doesNotMatch(html, /<section class="catalog-artist" data-artist="funkma"/, "other artists' tracks are left out");
  assert.doesNotMatch(html, /<section class="artist-head" data-artist="funkma"/, "other artists' heads are left out");
  assert.doesNotMatch(html, /<a href="https:\/\/trakks.org\/funkma\/tracks\/t-funk\/">/);
  // The list of other artists never shows their biography, only a short line.
  const others = (page) => page.slice(page.indexOf('<section class="artists"'), page.indexOf('<section id="story-page"'));
  assert.doesNotMatch(others(await renderDirectoryPage(artists, "funkma")), /From outer space/);
  assert.match(others(await renderDirectoryPage(artists, "funkma")), /The Energy Hour<\/span><span class="about">1 spår<\/span>/);
  assert.match(others(html), /FUNKMA<\/span><span class="about">Funk<\/span>/);
  assert.ok(html.indexOf('data-artist="the-energy-hour"', html.indexOf("drawer-list")) < html.indexOf('data-artist="funkma"', html.indexOf("drawer-list")),
    "the drawer lists whoever released last first");
  await assert.rejects(renderDirectoryPage(artists, "nobody"), /Unknown artist/);

  const home = await renderDirectoryPage(artists);
  assert.match(home, /<body data-artist=""/);
  assert.match(home, /<p class="bar-artist" hidden>/);
  assert.match(home, /<a class="drawer-all" href="\/">Alla artister/);
  assert.match(home, /<section class="catalog-artist" data-artist="funkma">/);
  assert.match(home, /<section class="catalog-artist" data-artist="the-energy-hour">/);
  assert.doesNotMatch(home, /<section class="artist-head"/);

  const schema = artistSchema(teh);
  assert.deepEqual([...new Set(schema["@graph"].map((node) => node["@type"]))], ["WebSite", "ProfilePage", "MusicGroup", "MusicRecording"]);
  const group = schema["@graph"][2];
  assert.equal(group.url, "https://trakks.org/the-energy-hour/");
  assert.equal(group.description, "From outer space.");
  assert.deepEqual(group.genre, ["Electronic"]);
  assert.equal(group.member.name, "Anders Mårtén");
  assert.equal(group.image, teh.tracks[0].cover);
  assert.deepEqual(group.sameAs, ["https://musicbrainz.org/artist/c4079535-c5f4-44b2-92fa-196476d36ce9"], "only https links are kept");
  assert.equal(artistSchema({ ...teh, summary: "A band." })["@graph"][2].description, "A band.", "a summary wins over the bio");
  assert.equal(artistSchema(funkma)["@graph"][2].sameAs, undefined, "an artist without links has no sameAs");

  const files = renderSiteFiles(artists, "2026-12-01");
  assert.match(files["sitemap.xml"], /<loc>https:\/\/trakks.org\/the-energy-hour\/<\/loc>/, "every artist page is in the sitemap");
  assert.match(files["robots.txt"], /https:\/\/trakks.org\/the-energy-hour\/sitemap.xml/);
  assert.match(files["llms.txt"], /Mer: https:\/\/trakks.org\/the-energy-hour\/llms.txt/);
});

test("an artist with its own domain gets its page there, in English", async () => {
  const { domainSchema, renderSiteFiles } = await import("../scripts/trakks-directory-page.js");
  const site = "https://the-energy-hour.com/";
  const teh = { slug: "the-energy-hour", name: "The Energy Hour", href: "/", site, bio: "From outer space.\n\nMore.",
    summary: "The Energy Hour is an electronic music project.", links: ["https://www.wikidata.org/wiki/Q142282293", "https://open.spotify.com/artist/1"],
    label: { name: "THE ENERGY HOUR", sameAs: ["https://musicbrainz.org/label/5a2a3c67-297c-4c1c-9c13-0b72cde7094e"] } };
  teh.tracks = normalizeTracks([{ id: "1", slug: "tokyo", title: "Tokyo", cover: `${MEDIA}/t.jpg`, audio: `${MEDIA}/t.m4a`, release: { date: "2026-11-20" } }], teh, MEDIA);
  assert.equal(teh.tracks[0].page, "https://the-energy-hour.com/tracks/tokyo/", "track pages live on the domain");
  assert.equal(teh.tracks[0].href, "https://the-energy-hour.com/?track=1");

  const html = await renderDirectoryPage([{ ...teh, ogImage: "https://the-energy-hour.com/images/og.jpg" }], "the-energy-hour", { domain: true, icons: { icon32: "/i32.png", icon192: "/i192.png", apple: "/a.png" } });
  assert.match(html, /<meta property="og:image" content="https:\/\/the-energy-hour.com\/images\/og.jpg">/, "the artist's own share image");
  assert.match(html, /<meta name="twitter:card" content="summary_large_image">/);
  assert.match(html, /aria-label="Next track"/, "the player speaks English too");
  assert.doesNotMatch(html, /All 1 artist|1 artist\b/, "no count of Trakks artists the domain page cannot know");
  assert.match(html, /<span class="about">trakks.org<\/span>/);
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<title>The Energy Hour<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/the-energy-hour.com\/">/);
  assert.match(html, /<meta property="og:locale" content="en_US">/);
  assert.match(html, /<meta name="description" content="The Energy Hour is an electronic music project. Listen to 1 track with stories and lyrics.">/);
  assert.match(html, /<p class="artist-about">From outer space.<\/p>/, "the bio shows");
  assert.match(html, /<a href="https:\/\/trakks.org\/">More artists from the label on Trakks<\/a>/);
  assert.match(html, /<a class="bar-home" href="https:\/\/trakks.org\/"/, "Trakks links go to trakks.org");
  assert.match(html, /The artist's links<\/h2>\s*<ul><li><a href="https:\/\/open.spotify.com\/artist\/1" rel="noopener">Spotify<\/a><\/li><\/ul>/);
  assert.ok(html.indexOf('class="artist-links"') > html.indexOf('class="catalog"') && html.indexOf('class="artist-links"') < html.indexOf('class="artists"'),
    "between the tracks and the other artists");
  assert.match(html, /<body [^>]*data-home="the-energy-hour"/);
  assert.match(html, /<link rel="icon" href="\/i32.png"/);
  assert.doesNotMatch(html, /Trakks<\/title>/);

  const graph = domainSchema(teh)["@graph"];
  const byType = (type) => graph.find((node) => node["@type"] === type);
  assert.equal(byType("MusicGroup")["@id"], "https://the-energy-hour.com/#artist", "the same @id as the track pages");
  assert.deepEqual(byType("MusicGroup").recordLabel, { "@id": "https://the-energy-hour.com/#label" });
  assert.equal(byType("Organization")["@id"], "https://the-energy-hour.com/#label");
  assert.deepEqual(byType("Organization").sameAs, ["https://musicbrainz.org/label/5a2a3c67-297c-4c1c-9c13-0b72cde7094e"]);
  assert.equal(byType("MusicRecording")["@id"], "https://the-energy-hour.com/tracks/tokyo/#recording");
  await assert.rejects(renderDirectoryPage([{ ...teh, site: "/x/" }], "the-energy-hour", { domain: true }), /https site/);

  // On Trakks the artist is linked to its domain and left out of Trakks' sitemap.
  const files = renderSiteFiles([{ ...teh, href: site }], "2026-12-09");
  assert.doesNotMatch(files["sitemap.xml"], /the-energy-hour/);
  assert.doesNotMatch(files["robots.txt"], /the-energy-hour/);
  assert.match(files["llms.txt"], /Mer: https:\/\/the-energy-hour.com\/llms.txt/);
});

test("normalizeTracks keeps tracks still on the old media host", () => {
  const artist = { slug: "funkma", name: "FUNKMA", href: "/funkma/" };
  const old = "https://media.the-energy-hour.com";
  const tracks = normalizeTracks([
    { id: "new", title: "Ny", cover: "https://media.trakks.org/funkma/c.jpg", audio: "https://media.trakks.org/funkma/a.m4a" },
    { id: "old", title: "Gammal", cover: `${old}/funkma/c.jpg`, audio: `${old}/funkma/a.m4a` }
  ], artist, "https://media.trakks.org");
  assert.deepEqual(tracks.map((t) => t.id), ["new", "old"]);
  assert.equal(tracks[1].audio, `${old}/funkma/a.m4a`);
});

test("the page opens on the latest release, preloads its cover and composes text to NFC", async () => {
  const track = (id, artist, date, cover) => ({ id, title: `T ${id}`, artist, artistSlug: artist, href: `/${artist}/?track=${id}`,
    page: `https://trakks.org/${artist}/tracks/${id}/`, cover: `${MEDIA}/${cover}.jpg`, audio: `${MEDIA}/${id}.m4a`, duration: 60, date, latest: false });
  const artists = [
    { slug: "a", name: "A", href: "/a/", bio: "Ma\u030arte\u0301n", tracks: [track("a1", "a", "2026-10-01", "ca1"), track("a2", "a", "2026-11-25", "ca2")] },
    { slug: "b", name: "B", href: "/b/", tracks: [track("b1", "b", "2026-11-01", "cb1")] }
  ];
  const data = (html) => JSON.parse(html.match(/id="trakks-tracks">(.*?)<\/script>/s)[1]);
  const preload = (html) => html.match(/<link rel="preload" href="([^"]+)" as="image" fetchpriority="high">/)?.[1];

  const home = await renderDirectoryPage(artists);
  assert.deepEqual(data(home).map((item) => item.id), ["a2", "a1", "b1"], "the newest release date comes first");
  assert.equal(preload(home), `${MEDIA}/ca2.jpg`);
  assert.ok(home.includes(`<link rel="preconnect" href="${MEDIA}" crossorigin>`));

  const pageB = await renderDirectoryPage(artists, "b");
  assert.equal(preload(pageB), `${MEDIA}/cb1.jpg`, "an artist page preloads its own first cover");
  const pageA = await renderDirectoryPage(artists, "a");
  assert.equal(preload(pageA), `${MEDIA}/ca2.jpg`);

  assert.ok(!/[\u0300-\u036f]/.test(pageA), "no combining marks are left");
  assert.ok(pageA.includes("Mårtén"));
  assert.equal(preload(await renderDirectoryPage([])), undefined, "no tracks, no preload");
});

test("a remix keeps its original's id for the back of the cover", () => {
  const entry = (id, remixOf) => ({ id, title: id, cover: `${MEDIA}/${id}.jpg`, audio: `${MEDIA}/${id}.m4a`, remixOf });
  const [remix, plain, bad] = normalizeTracks([entry("r1", "o-1"), entry("p1"), entry("b1", "<o>")], { slug: "a", name: "A", href: "/a/" }, MEDIA);
  assert.equal(remix.remixOf, "o-1");
  assert.equal("remixOf" in plain, false);
  assert.equal("remixOf" in bad, false);
});

test("cover variants reach the page as a srcset, and the preload offers the same choice", async () => {
  const entry = (id, coverSet) => ({ id, title: id, cover: `${MEDIA}/${id}-cover-aaaa1111.jpg`, audio: `${MEDIA}/${id}.m4a`, coverSet,
    release: { date: "2026-11-20" } });
  const [withSet, without] = normalizeTracks([
    entry("v1", [
      { url: `${MEDIA}/v1-cover-800w-bbbb2222.webp`, width: 800 },
      { url: "https://elsewhere.example/v1-cover-400w-cccc3333.webp", width: 400 },
      { url: `${MEDIA}/v1-cover-400w-dddd4444.webp`, width: 400 },
      { url: `${MEDIA}/v1-cover-0w-eeee5555.webp`, width: 0 }
    ]),
    entry("v2")
  ], { slug: "a", name: "A", href: "/a/" }, MEDIA);
  assert.deepEqual(withSet.coverSet, [
    { url: `${MEDIA}/v1-cover-400w-dddd4444.webp`, width: 400 },
    { url: `${MEDIA}/v1-cover-800w-bbbb2222.webp`, width: 800 }
  ], "only well-formed variants on the media host, narrowest first");
  assert.equal("coverSet" in without, false);

  const html = await renderDirectoryPage([{ slug: "a", name: "A", href: "/a/", tracks: [{ ...withSet, artistSlug: "a", page: "https://trakks.org/a/" }] }]);
  assert.ok(html.includes(`<span class="stack"><img src="${MEDIA}/v1-cover-400w-dddd4444.webp"`), "the drawer uses the smallest rendering");
  assert.match(html, new RegExp(`<link rel="preload" href="${MEDIA}/v1-cover-aaaa1111.jpg" imagesrcset="${MEDIA}/v1-cover-400w-dddd4444.webp 400w, ${MEDIA}/v1-cover-800w-bbbb2222.webp 800w" imagesizes="[^"]+" as="image" fetchpriority="high">`));
});

test("the track index shares through the share sheet on touch devices and copies elsewhere", () => {
  assert.equal(shareMode({ coarsePointer: true, canShare: true }), "share");
  assert.equal(shareMode({ coarsePointer: true, canShare: false }), "copy", "no Web Share API: copy");
  assert.equal(shareMode({ coarsePointer: false, canShare: true }), "copy", "desktop Safari has navigator.share but copies");
  assert.equal(shareMode({ coarsePointer: false, canShare: false }), "copy");
});

test("the page ships the track index's share button and notice, added by script so the index stays plain", async () => {
  const artists = [
    { slug: "funkma", name: "FUNKMA", href: "/funkma/", tracks: [
      { id: "a1", title: "T Funk", artist: "FUNKMA", href: "/funkma/?track=a1", page: "https://trakks.org/funkma/tracks/t-funk/",
        cover: `${MEDIA}/c.jpg`, audio: `${MEDIA}/a.m4a`, duration: 182, date: "2026-11-20", teaser: "Funk", latest: false }] }
  ];
  const html = await renderDirectoryPage(artists);
  assert.match(html, /<li><a href="https:\/\/trakks.org\/funkma\/tracks\/t-funk\/">T Funk<\/a><\/li>/, "no button in the static index");
  assert.match(html, /function enhanceCatalog\(\)/);
  assert.match(html, /\.share-track \{/);
  assert.match(html, /\.share-notice \{/);
  assert.match(html, /Länken är kopierad/);
});

test("the lock screen gets track buttons instead of ten-second skips, again each time the audio starts", () => {
  const audio = Object.assign(new EventTarget(), { currentTime: 0 });
  const calls = [];
  let handlers = {};
  const mediaSession = {
    setActionHandler(action, handler) {
      if (action === "seekforward") throw new TypeError("unknown action");
      handlers[action] = handler;
    }
  };
  lockScreenControls(mediaSession, audio, { previous: () => calls.push("previous"), next: () => calls.push("next") });
  assert.equal(typeof handlers.nexttrack, "function", "set before anything has played");

  handlers = {};
  audio.dispatchEvent(new Event("playing"));
  assert.equal(handlers.seekbackward, null, "the skip is turned off");
  handlers.previoustrack();
  handlers.nexttrack();
  assert.deepEqual(calls, ["previous", "next"], "an unknown action does not stop the others");

  handlers.seekto({ seekTime: 42 });
  assert.equal(audio.currentTime, 42);
  handlers.seekto({});
  assert.equal(audio.currentTime, 42, "no time, no seek");
  assert.equal("play" in handlers || "pause" in handlers, false, "play and pause are the browser's own");
});

test("coming back to the page restarts audio that stands still, and only that", async () => {
  const visit = async ({ paused = false, ended = false, hidden = false, moves = false }) => {
    const calls = [];
    const audio = {
      paused, ended, currentTime: 12,
      pause() { calls.push("pause"); this.paused = true; },
      play() { calls.push("play"); this.paused = false; return Promise.resolve(); }
    };
    const page = Object.assign(new EventTarget(), { hidden });
    resumeStalled(audio, page, { wait: 5 });
    page.dispatchEvent(new Event("visibilitychange"));
    if (moves) audio.currentTime = 12.4;
    await new Promise((resolve) => setTimeout(resolve, 25));
    return calls;
  };
  assert.deepEqual(await visit({}), ["pause", "play"], "says it plays but stands still");
  assert.deepEqual(await visit({ moves: true }), [], "really playing");
  assert.deepEqual(await visit({ paused: true }), [], "paused by the listener");
  assert.deepEqual(await visit({ ended: true }), [], "played to the end");
  assert.deepEqual(await visit({ hidden: true }), [], "still out of view");
});

test("the scene tells a story a sentence at a time, and divides long ones at a clause", () => {
  assert.deepEqual(storyPhrases("Resan gick norrut. Men det var en illusion!\n\nÄndå blir det fler resor."),
    ["Resan gick norrut.", "Men det var en illusion!", "Ändå blir det fler resor."]);
  const long = storyPhrases("The question catches them off guard: how are you supposed to choose between the person you love and the groove that won't let you go?");
  assert.deepEqual(long, ["The question catches them off guard:", "how are you supposed to choose between the person you love and the groove that won't let you go?"]);
  assert.deepEqual(storyPhrases("Version 2.0 av låten"), ["Version 2.0 av låten"], "a number is not the end of a sentence");
  assert.deepEqual(storyPhrases(""), []);
  assert.deepEqual(storyPhrases(undefined), []);
});

test("the story starts where the listener comes in, pauses between phrases and ends", () => {
  const phrases = ["One two three.", "Four."];
  const first = readingTime(phrases[0]);
  assert.equal(nextTelling(null, 0, phrases), null, "not before the song has begun");
  assert.equal(nextTelling(null, 60, []), null);
  let telling = nextTelling(null, 60, phrases);
  assert.equal(phraseAt(telling, 60, phrases), "One two three.");
  telling = nextTelling(telling, 60 + first + 0.3, phrases);
  assert.equal(phraseAt(telling, 60 + first + 0.3, phrases), null, "a pause between two phrases");
  telling = nextTelling(telling, 60 + first + 0.7, phrases);
  assert.equal(phraseAt(telling, 60 + first + 0.7, phrases), "Four.");
  assert.deepEqual(nextTelling(telling, 20, phrases), { index: 1, from: 20 }, "a seek tells the same phrase again");
  telling = nextTelling(telling, 60 + first + 0.7 + readingTime("Four.") + 0.7, phrases);
  assert.equal(telling.index, 2);
  assert.equal(phraseAt(telling, 90, phrases), null);
  assert.equal(nextTelling(telling, 120, phrases), telling, "told once");
  assert.equal(nextTelling(telling, 0.1, phrases), null, "and again when the song starts over");
});

test("the scene's lyrics are the sung lines, and only with a time for each", () => {
  const lyrics = "[Verse 1]\r\n One \n\nTwo\n";
  assert.deepEqual(sungLines(lyrics, [1, 2]), [{ text: "One", at: 1 }, { text: "Two", at: 2 }]);
  assert.deepEqual(sungLines(lyrics, [1, 2]).map(({ text }) => text), lyricLines(lyrics), "the same lines as in the admin");
  assert.equal(sungLines(lyrics, [1]), null, "the lyrics have changed since");
  assert.equal(sungLines("", []), null);
  assert.equal(sungLines(lyrics, undefined), null);
});

test("the scene shows the line being sung and the next, and makes room in the gaps", () => {
  const lines = sungLines("One\nTwo\nThree", [20, 24, 50]);
  const [one, two, three] = lines;
  assert.deepEqual(sungAt(lines, 5), { lines: [], now: null, free: 13 }, "nobody sings yet");
  assert.deepEqual(sungAt(lines, 18.5), { lines: [one, two], now: null, free: 0 }, "the first lines show before they begin");
  assert.deepEqual(sungAt(lines, 20), { lines: [one, two], now: one, free: 0 });
  assert.deepEqual(sungAt(lines, two.at - 0.5), { lines: [two], now: null, free: 0 }, "the next line scrolls up before it is sung");
  assert.deepEqual(sungAt(lines, 25), { lines: [two], now: two, free: 0 });
  assert.deepEqual(sungAt(lines, 31), { lines: [], now: null, free: 17 });
  assert.deepEqual(sungAt(lines, 49), { lines: [three], now: null, free: 0 });
  assert.deepEqual(sungAt(lines, 60, 90), { lines: [], now: null, free: 30 }, "to the end of the song");
  assert.deepEqual(sungAt(lines, 60, 58), { lines: [three], now: three, free: 0 });
  const quick = sungLines("a\nb\nc", [0, 1, 2]);
  assert.equal(sungAt(quick, 0.5).now, quick[0], "a short line has most of its time");
  assert.deepEqual(sungAt(quick, 0.7), { lines: quick.slice(1), now: null, free: 0 });
});

test("the story waits for a gap in the lyrics that is long enough", () => {
  const phrases = storyPhrases("One two three. Four.");
  const first = readingTime(phrases[0]);
  let telling = nextTelling(null, 30, phrases, 0);
  assert.deepEqual(telling, { index: 0, from: null });
  assert.equal(phraseAt(telling, 30, phrases), null);
  assert.equal(nextTelling(telling, 31, phrases, first - 0.1), telling, "too short");
  telling = nextTelling(telling, 40, phrases, first + 1);
  assert.equal(phraseAt(telling, 40, phrases), "One two three.");
  telling = nextTelling(telling, 40 + first + 0.7, phrases, 0.3);
  assert.deepEqual(telling, { index: 1, from: null }, "the next phrase waits for the next gap");
  telling = nextTelling(telling, 80, phrases, 20);
  assert.equal(phraseAt(telling, 80, phrases), "Four.");
  assert.deepEqual(nextTelling(telling, 80.2, phrases, 0), { index: 1, from: null }, "a seek into a verse");
});

test("only well-formed times of the lyrics reach the page", () => {
  const entry = (more) => ({ id: "1", title: "T", cover: `${MEDIA}/t.jpg`, audio: `${MEDIA}/t.m4a`, lyrics: `${MEDIA}/lyrics/t.txt`, ...more });
  const read = (more) => normalizeTracks([entry(more)], { slug: "a", name: "A", href: "/a/" }, MEDIA)[0].lyricTimes;
  assert.deepEqual(read({ lyricTimes: [0, 1.5] }), [0, 1.5]);
  for (const lyricTimes of [undefined, [], [2, 1], [1, "2"], [null], "1"]) assert.equal(read({ lyricTimes }), undefined);
  assert.equal(read({ lyricTimes: [1], lyrics: "" }), undefined);
});

test("the scene changes picture where the music lifts", () => {
  assert.deepEqual(sceneCuts(40, null), [0, 12, 24]);
  const energy = new Uint8Array(400).fill(50).fill(200, 135);
  const cuts = sceneCuts(40, energy);
  assert.equal(cuts[1], 13.5);
  assert.equal(cuts[2], 24);
  assert.deepEqual(sceneCuts(0, null), [0]);
});

test("the scene shows the cover in turn with the song's own pictures", () => {
  const cover = [0, 1, 2].map((index) => sceneView(index));
  assert.deepEqual(cover.map(({ image }) => image), [null, null, null]);
  assert.deepEqual(cover[0], { image: null, x: 50, y: 50, zoom: 1, grow: 0.22 }, "the whole cover first");
  assert.notDeepEqual(cover[1], cover[2], "and then its parts, as without pictures");
  const images = [{ x: 20, y: 30 }, { x: 70, y: 40 }];
  const views = Array.from({ length: 6 }, (_, index) => sceneView(index, images));
  assert.deepEqual(views.map(({ image }) => image), [null, 0, 1, null, 0, 1]);
  assert.deepEqual(views[2], { image: 1, x: 70, y: 40, zoom: 1, grow: 0.4 });
  assert.ok(views[4].zoom > views[1].zoom, "closer the next time");
  const many = Array.from({ length: 4 }, () => ({ x: 50, y: 50 }));
  assert.deepEqual(Array.from({ length: 12 }, (_, index) => sceneView(index, many).image),
    [null, 0, 1, null, 2, 3, 0, null, 1, 2, null, 3], "the cover comes back now and then");
  const coverViews = [0, 3, 7, 10].map((index) => sceneView(index, many).x);
  assert.equal(new Set(coverViews).size, 4, "each time another part of it");
});

test("the scene changes picture in three ways, the same each time for a song", () => {
  const duration = 240;
  const energy = Uint8Array.from({ length: 2400 }, (_, i) => (i < 700 ? 40 : i < 1440 ? 160 : 210));
  const cuts = sceneCuts(duration, energy);
  const kinds = (images, seed) => sceneMoves(cuts, duration, energy, images, seed).map(({ kind }) => kind);
  const own = kinds([{ x: 1, y: 1 }], "a");
  assert.equal(own.length, cuts.length);
  assert.deepEqual(own.slice(0, 3), ["sweep", "split", "sweep"]);
  assert.equal(own.filter((kind) => kind === "shards").length, 2, "only where the music lifts");
  assert.ok(own.every((kind, k) => kind === "sweep" || kind !== own[k - 1]));
  assert.equal(kinds([], "a").includes("split"), false, "the cover is not shown beside itself");
  const sides = (seed) => sceneMoves(cuts, duration, energy, [], seed).map(({ under }) => under);
  assert.deepEqual(sides("a-song"), sides("a-song"));
  assert.notDeepEqual(sides("a-song"), sides("another"));
  assert.deepEqual(sceneMoves([0, 12], 30, null).map(({ kind }) => kind), ["sweep", "sweep"]);
});

test("the scene fetches the smallest picture that fills the screen", () => {
  const upright = [{ url: "s", width: 960, height: 1280 }, { url: "l", width: 1536, height: 2048 }];
  const lying = [{ url: "s", width: 1280, height: 960 }, { url: "l", width: 2048, height: 1536 }];
  assert.equal(pictureFor(upright, 390, 844, 3), "s");
  assert.equal(pictureFor(lying, 390, 844, 3), "l", "cropped to a tall screen");
  assert.equal(pictureFor(lying, 1440, 900, 2), "l");
  assert.equal(pictureFor(lying, 1440, 900, 2, true), "s", "data saver");
  assert.equal(pictureFor([upright[0]], 1440, 900, 2), "s", "the only one there is");
});

test("a track's own pictures reach the page, only from the media site and whole", () => {
  const artist = { slug: "a", name: "A", href: "/a/" };
  const track = (images) => normalizeTracks([{ id: "1", title: "T", cover: `${MEDIA}/t.jpg`, audio: `${MEDIA}/t.m4a`, images }], artist, MEDIA)[0];
  const entry = (name, width = 1280) => ({ url: `${MEDIA}/${name}.webp`, width, height: 720 });
  assert.deepEqual(track([{ x: 10, y: 20, set: [entry("l", 2048), entry("s")] }]).images, [{ x: 10, y: 20, set: [entry("s"), entry("l", 2048)] }]);
  for (const bad of [undefined, "x", [], [null], [{ x: 10, y: 101, set: [entry("s")] }], [{ x: 1, y: 1, set: [{ ...entry("s"), url: "https://evil.example/s.webp" }] }]]) {
    assert.equal("images" in track(bad), false);
  }
  assert.equal(track(Array.from({ length: 9 }, () => ({ x: 1, y: 1, set: [entry("s")] }))).images.length, 6);
});

test("the scene's waveform takes its colour from the cover", () => {
  assert.equal(songColour("#5a2230"), "hsl(345, 96%, 70%)");
  assert.match(songColour("#39363f"), /, 14%, 70%\)$/, "a grey cover gives a grey");
  assert.equal(songColour(null), "#ff9d16");
});

test("every page carries the assistant and the scene in its own language", async () => {
  const artist = { slug: "teh", name: "TEH", href: "/teh/", site: "https://teh.example/" };
  artist.tracks = normalizeTracks([{ id: "1", title: "T", cover: `${MEDIA}/t.jpg`, audio: `${MEDIA}/t.m4a`, release: { date: "2026-11-28" } }], artist, MEDIA);
  const home = await renderDirectoryPage([artist]);
  const domain = await renderDirectoryPage([artist], "teh", { domain: true });
  for (const html of [home, domain]) {
    assert.match(html, /<button id="assistant" type="button" hidden>/);
    assert.match(html, /<div id="scene" role="dialog"[^>]* hidden>/);
    assert.match(html, /#assistant \{ position: fixed/);
    assert.match(html, /class="scene-top">.*<div class="scene-linked"><\/div><\/div>/, "room for the song's other versions under its name");
    assert.match(html, /function startScene\(/);
    const controls = html.slice(html.indexOf('class="scene-controls"'), html.indexOf('id="scene-ask"'));
    assert.match(controls, /scene-prev.*scene-play.*scene-next[\s\S]*class="seek"/, "skip, play and skip, then the waveform");
    const script = html.slice(html.indexOf('<script type="module">') + 22, html.lastIndexOf("</script>"));
    assert.doesNotMatch(script, /^(import|export) /m);
    assert.doesNotThrow(() => new Function(script), "the inlined files do not collide");
  }
  assert.match(home, />Följ med in<\/button>/);
  assert.match(domain, />Step inside<\/button>/);
});

test("an artist's links: one per service, other sites by name, databases left out", async () => {
  const { artistLinks } = await import("../scripts/trakks-directory-page.js");
  assert.deepEqual(artistLinks(["https://open.spotify.com/artist/6", "https://www.konst.org/swe/annat/funkma.html", "https://www.youtube.com/@a",
    "https://www.youtube.com/channel/b", "https://musicbrainz.org/artist/c", "http://example.com/", "javascript:alert(1)", "https://"]), [
    { label: "Spotify", url: "https://open.spotify.com/artist/6" },
    { label: "konst.org", url: "https://www.konst.org/swe/annat/funkma.html" },
    { label: "YouTube", url: "https://www.youtube.com/@a" }
  ]);
  assert.deepEqual(artistLinks(undefined), []);
  const artists = [{ slug: "a", name: "A", href: "/a/", tracks: [], links: ["https://www.konst.org/?a=1&b=2"] }, { slug: "b", name: "B", href: "/b/", tracks: [] }];
  assert.match(await renderDirectoryPage(artists, "a"), /Artistens länkar<\/h2>\s*<ul><li><a href="https:\/\/www.konst.org\/\?a=1&amp;b=2" rel="noopener">konst.org</);
  for (const slug of ["b", null]) assert.match(await renderDirectoryPage(artists, slug), /<section class="artist-links" aria-labelledby="links-heading" hidden>/);
});
