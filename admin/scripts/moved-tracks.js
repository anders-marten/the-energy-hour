import { readFile } from "node:fs/promises";

// The site an artist's pages live on: its own domain (artist.json
// "siteUrl") or its place on trakks.org.
async function siteFor(slug) {
  const config = await readFile(new URL(`../../artists/${slug}/artist.json`, import.meta.url), "utf8")
    .then(JSON.parse, (error) => { if (error.code === "ENOENT") return {}; throw error; });
  return config.siteUrl ? config.siteUrl.replace(/\/*$/, "/") : `https://trakks.org/${slug}/`;
}

/**
 * Tracks that have left an artist for another one: a Map from the old
 * artist's slug to [{ id, slug, page, player }], where slug is the old
 * address and page and player are the track's new ones.
 */
export async function readMovedTracks(client) {
  // Not there in a database without migration 022.
  const { rows: [{ exists }] } = await client.query("SELECT to_regclass('energy_hour.moved_track') IS NOT NULL AS exists");
  if (!exists) return new Map();
  const { rows } = await client.query("SELECT * FROM energy_hour.moved_track ORDER BY from_artist, track_id");
  const moved = new Map();
  for (const row of rows) {
    const site = await siteFor(row.to_artist);
    if (!moved.has(row.from_artist)) moved.set(row.from_artist, []);
    moved.get(row.from_artist).push({
      id: row.track_id,
      slug: row.from_slug,
      page: `${site}tracks/${row.to_slug}/`,
      player: `${site}?track=${encodeURIComponent(row.track_id)}`
    });
  }
  return moved;
}
