const ARTIST_SLUG = process.env.ARTIST || "the-energy-hour";
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(ARTIST_SLUG)) throw new Error("Invalid ARTIST: " + ARTIST_SLUG);

const SITE_BASE_PATH = ARTIST_SLUG === "the-energy-hour" && process.env.TEH_TRAKKS_BUILD !== "true" ? "/" : "/" + ARTIST_SLUG + "/";

module.exports = { ARTIST_SLUG, SITE_BASE_PATH };
