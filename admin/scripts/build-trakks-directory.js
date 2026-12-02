import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createProfileClient } from "./profile-database.js";
import { fetchArtistTracks, renderDirectoryPage, renderSiteFiles, HOME_ASSETS, HOME_FONTS } from "./trakks-directory-page.js";

const output = process.argv[2] || "dist-trakks";
const trakksOrigin = process.env.TRAKKS_DIRECTORY_ARTIST_ORIGIN || "https://trakks.org";
const legacyOrigin = process.env.TRAKKS_DIRECTORY_LEGACY_ORIGIN || "https://the-energy-hour.com";
const mediaOrigin = process.env.TRAKKS_DIRECTORY_MEDIA_ORIGIN || "https://media.the-energy-hour.com";

const client = createProfileClient();
await client.connect();
let profiles;
try {
  ({ rows: profiles } = await client.query(
    "SELECT slug, name, tagline, bio, accent_color FROM energy_hour.artist WHERE build_enabled ORDER BY slug"
  ));
} finally {
  await client.end();
}

// The accent the artist's own page uses (see scripts/site-content.js): the
// profile's colour, else the checked-in artist.json, else the default.
async function accentFor(profile) {
  if (profile.accent_color) return profile.accent_color;
  try {
    const config = JSON.parse(await readFile(new URL(`../../artists/${profile.slug}/artist.json`, import.meta.url), "utf8"));
    return config.accentColor || null;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

const artists = (await Promise.all(profiles.map(async (profile) => {
  const { slug } = profile;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 63) {
    throw new Error("Invalid artist slug: " + slug);
  }
  const legacy = slug === "the-energy-hour";
  const path = legacy ? "/" : `/${slug}/`;
  const marker = new URL(path + "content-version.txt", legacy ? legacyOrigin : trakksOrigin);
  const response = await fetch(marker, { signal: AbortSignal.timeout(10000), redirect: "error" });
  if (response.status === 404) return null;
  if (!response.ok || !/^[a-f0-9]{64}$/.test((await response.text()).trim())) {
    throw new Error(`Invalid publication marker for ${slug} (HTTP ${response.status})`);
  }
  // Every artist's page is on trakks.org, rendered with the homepage. Their
  // own site (track pages, sitemap, llms.txt) is where it is published: The
  // Energy Hour's is still on its old domain.
  const artist = { ...profile, href: `/${slug}/`, site: legacy ? `${legacyOrigin}/` : path, accent: await accentFor(profile) };
  return { ...artist, tracks: await fetchArtistTracks(artist, mediaOrigin) };
}))).filter(Boolean);

await mkdir(output, { recursive: true });
await writeFile(join(output, "index.html"), await renderDirectoryPage(artists));
// The same page for each artist, at trakks.org/<slug>/.
for (const artist of artists) {
  await mkdir(join(output, artist.slug), { recursive: true });
  await writeFile(join(output, artist.slug, "index.html"), await renderDirectoryPage(artists, artist.slug));
}
// Next to the page at the root of trakks.org: the web app manifest, robots,
// sitemap and llms.txt, and the icons and share image (admin/trakks-home).
for (const [name, content] of Object.entries(renderSiteFiles(artists))) await writeFile(join(output, name), content);
for (const name of HOME_ASSETS) await copyFile(new URL(`../trakks-home/${name}`, import.meta.url), join(output, name));
for (const name of HOME_FONTS) await copyFile(new URL(`../../src/fonts/${name}`, import.meta.url), join(output, name));
const trackCount = artists.reduce((sum, artist) => sum + artist.tracks.length, 0);
console.log(`Rendered ${artists.length} published artists with ${trackCount} tracks.`);
