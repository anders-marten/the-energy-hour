import test from "node:test";
import assert from "node:assert/strict";
import shared from "../../scripts/moved-tracks.js";
import siteContent from "../../scripts/site-content.js";
import seoContent from "../../scripts/generate-seo-content.js";
import { insertByReleaseDate } from "../src/service.js";
import { renderDirectoryPage } from "../scripts/trakks-directory-page.js";

const { movedTracks, movedPage } = shared;
const moved = { id: "2258416265", slug: "man-cave", page: "https://trakks.org/funkma/tracks/man-cave/", player: "https://trakks.org/funkma/?track=2258416265" };

test("the build's list of moved tracks is empty when nothing has moved", () => {
  for (const value of [undefined, "", "null", "[]"]) assert.deepEqual(movedTracks(value), []);
  assert.deepEqual(movedTracks(JSON.stringify([moved], null, 2)), [moved]);
  assert.throws(() => movedTracks(JSON.stringify([{ ...moved, slug: "../x" }])), /Invalid moved track/);
  assert.throws(() => movedTracks(JSON.stringify([{ ...moved, page: "javascript:alert(1)" }])), /Invalid moved track/);
});

test("the page at the old address forwards to the new one", () => {
  const html = movedPage(moved);
  assert.ok(html.includes(`<link rel="canonical" href="${moved.page}">`));
  assert.ok(html.includes(`<meta http-equiv="refresh" content="0; url=${moved.page}">`));
  // publish-artist.sh refuses pages that contain it.
  assert.ok(!html.includes("noindex"));
});

test("the old artist's page knows where ?track= links go", async () => {
  const artist = { slug: "hjalmar", name: "Hjalmar", href: "/hjalmar/", links: [], genres: [], tracks: [] };
  const html = await renderDirectoryPage([artist], "hjalmar", { moved: [moved] });
  assert.ok(html.includes(`id="trakks-moved">{"${moved.id}":"${moved.player}"}</script>`));
  assert.ok(!(await renderDirectoryPage([artist], "hjalmar")).includes('id="trakks-moved">'));
});

test("a renamed track keeps the address it was published with", () => {
  const slugs = siteContent.trackSlugs([{ id: "1", title: "New name", slug: "old-name" }, { id: "2", title: "Älgö funk" }]);
  assert.deepEqual([...slugs.values()], ["old-name", "algo-funk"]);
  // As the build reads the playlist: the track pages and the sitemap must use
  // the address the homepage links to.
  const built = seoContent.normalizeTracks([{ id: "1", title: "New name", slug: "old-name" }]);
  assert.deepEqual([...siteContent.trackSlugs(built).values()], ["old-name"]);
});

test("a moved track is placed by its release date", () => {
  const track = (id, date) => ({ id, release: { date } });
  const list = [track("a", "2026-03-01"), track("undated"), track("b", "2025-01-01"), track("c", "2024-01-01")];
  const order = (entry) => insertByReleaseDate(list, entry).map(({ id }) => id).join(" ");
  assert.equal(order(track("x", "2026-04-01")), "x a undated b c");
  assert.equal(order(track("x", "2025-06-01")), "a undated x b c");
  assert.equal(order(track("x", "2023-01-01")), "a undated b c x");
  assert.equal(order(track("x")), "a undated b c x");
});
