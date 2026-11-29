// Shared site facts and texts for the generated HTML, JSON-LD, track pages,
// sitemap and llms.txt. Keep facts verified; nothing is invented.
//
// Everything artist-specific lives in artists/<slug>/artist.json; ARTIST
// picks which one this build is for (The Energy Hour by default, the
// platform's first artist). See AND-129 in Linear.
const fs = require("fs");
const path = require("path");

const ARTIST_SLUG = process.env.ARTIST || "the-energy-hour";
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(ARTIST_SLUG)) throw new Error(`Invalid ARTIST "${ARTIST_SLUG}".`);
const ARTIST = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "artists", ARTIST_SLUG, "artist.json"), "utf8"));

const SITE_URL = ARTIST.siteUrl;
const ARTIST_NAME = ARTIST.name;
const ARTIST_PERSON = ARTIST.person;
const ARTIST_LOCATION = ARTIST.location;
// Short third-person summary (meta description, JSON-LD, llms.txt intro).
const ARTIST_DESCRIPTION = ARTIST.description;
const ARTIST_SUMMARY = ARTIST.summary;
// The artist's own words, shown in the About section and in llms.txt.
const ARTIST_BIO = ARTIST.bio;
const ARTIST_SAME_AS = ARTIST.sameAs;

/** URL-safe slug from a track title, for /tracks/<slug>/. */
function slugify(title) {
  return String(title)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Unique slug per track id; throws if two tracks would share a slug. */
function trackSlugs(tracks) {
  const slugs = new Map();
  const used = new Set();
  for (const track of tracks) {
    const slug = slugify(track.title) || track.id;
    if (used.has(slug)) throw new Error(`Duplicate track slug "${slug}" for ${track.title}`);
    used.add(slug);
    slugs.set(track.id, slug);
  }
  return slugs;
}

function trackUrl(slug) {
  return `${SITE_URL}/tracks/${slug}/`;
}

/** Seconds to ISO 8601 duration, e.g. 245 -> PT4M5S. */
function isoDuration(seconds) {
  const total = Math.round(Number(seconds) || 0);
  if (!total) return "";
  return `PT${Math.floor(total / 60)}M${total % 60}S`;
}

module.exports = {
  ARTIST,
  SITE_URL,
  ARTIST_NAME,
  ARTIST_PERSON,
  ARTIST_LOCATION,
  ARTIST_DESCRIPTION,
  ARTIST_SUMMARY,
  ARTIST_BIO,
  ARTIST_SAME_AS,
  slugify,
  trackSlugs,
  trackUrl,
  isoDuration
};
