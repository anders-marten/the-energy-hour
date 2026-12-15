import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createProfileClient } from "./profile-database.js";
import { readMovedTracks } from "./moved-tracks.js";
import { fetchArtistTracks, renderDirectoryPage, renderSiteFiles, HOME_ASSETS, HOME_FONTS } from "./trakks-directory-page.js";

const output = process.argv[2] || "dist-trakks";
const trakksOrigin = process.env.TRAKKS_DIRECTORY_ARTIST_ORIGIN || "https://trakks.org";
const mediaOrigin = process.env.TRAKKS_DIRECTORY_MEDIA_ORIGIN || "https://media.trakks.org";

const client = createProfileClient();
await client.connect();
let profiles;
let moved;
try {
  ({ rows: profiles } = await client.query(
    "SELECT slug, name, tagline, bio, links, accent_color FROM energy_hour.artist WHERE build_enabled ORDER BY slug"
  ));
  moved = await readMovedTracks(client);
} finally {
  await client.end();
}

// The checked-in artist.json (artists/<slug>/), when there is one. It fills
// in what the profile leaves empty: accent, bio, links and the facts the
// artist's structured data uses (genres, member, location).
async function configFor(slug) {
  try {
    return JSON.parse(await readFile(new URL(`../../artists/${slug}/artist.json`, import.meta.url), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

function withConfig(profile, config) {
  const links = profile.links?.length ? profile.links : config.sameAs || [];
  // An artist with a domain of its own (artist.json "siteUrl", e.g.
  // https://the-energy-hour.com) is linked there from Trakks: its page,
  // track pages, sitemap and llms.txt live on that domain.
  const domain = /^https:\/\/[a-z0-9.-]+\/?$/.test(config.siteUrl || "") && !config.siteUrl.startsWith("https://trakks.org")
    ? config.siteUrl.replace(/\/?$/, "/") : null;
  return {
    ...profile,
    ...(domain ? { site: domain, domainHref: domain } : {}),
    label: config.label || null,
    // The profile's colour, else artist.json, else the default (see scripts/site-content.js).
    accent: profile.accent_color || config.accentColor || null,
    bio: profile.bio || (config.bio || []).join("\n\n") || null,
    // A short third-person summary for search snippets (artist.json description).
    summary: config.description || null,
    links: links.filter((link) => /^https:\/\//.test(link)),
    genres: config.genres || [],
    person: config.person || null,
    location: config.location || null
  };
}

const artists = (await Promise.all(profiles.map(async (profile) => {
  const { slug } = profile;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 63) {
    throw new Error("Invalid artist slug: " + slug);
  }
  const path = `/${slug}/`;
  const marker = new URL(path + "content-version.txt", trakksOrigin);
  const response = await fetch(marker, { signal: AbortSignal.timeout(10000), redirect: "error" });
  if (response.status === 404) return null;
  if (!response.ok || !/^[a-f0-9]{64}$/.test((await response.text()).trim())) {
    throw new Error(`Invalid publication marker for ${slug} (HTTP ${response.status})`);
  }
  const configured = withConfig(profile, await configFor(slug));
  const artist = { ...configured, href: configured.domainHref || path };
  return { ...artist, tracks: await fetchArtistTracks(artist, mediaOrigin) };
}))).filter(Boolean);

await mkdir(output, { recursive: true });
await writeFile(join(output, "index.html"), await renderDirectoryPage(artists));
// The same page for each artist, at trakks.org/<slug>/.
for (const artist of artists) {
  await mkdir(join(output, artist.slug), { recursive: true });
  await writeFile(join(output, artist.slug, "index.html"), await renderDirectoryPage(artists, artist.slug, { moved: moved.get(artist.slug) }));
}
// Next to the page at the root of trakks.org: the web app manifest, robots,
// sitemap and llms.txt, and the icons and share image (admin/trakks-home).
for (const [name, content] of Object.entries(renderSiteFiles(artists))) await writeFile(join(output, name), content);
for (const name of HOME_ASSETS) await copyFile(new URL(`../trakks-home/${name}`, import.meta.url), join(output, name));
for (const name of HOME_FONTS) await copyFile(new URL(`../../src/fonts/${name}`, import.meta.url), join(output, name));
const trackCount = artists.reduce((sum, artist) => sum + artist.tracks.length, 0);
console.log(`Rendered ${artists.length} published artists with ${trackCount} tracks.`);
