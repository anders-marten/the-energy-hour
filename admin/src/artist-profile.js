const LABEL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// Names an artist's slug (trakks.org/<slug>/) or subdomain
// (<subdomain>.trakks.org) cannot take: the first path segments the CDN
// keeps from the artist routing (docs/trakks-routing/production-baseline.md)
// and the hostnames trakks.org uses or will use for itself. admin.html
// checks the same list as the name is typed; a test keeps them equal.
export const RESERVED_ARTIST_NAMES = ["admin", "api", "app", "cdn", "mail", "media", "published", "static", "test", "www"];
export const RESERVED_ARTIST_PREFIXES = ["routing-sandbox-"];

export function isReservedArtistName(value) {
  return RESERVED_ARTIST_NAMES.includes(value) || RESERVED_ARTIST_PREFIXES.some((prefix) => value.startsWith(prefix));
}

export function validateArtistProfile(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Artistprofilen måste vara ett objekt.");
  }

  const name = profileText(input.name, 120, "Namnet");
  if (!name) throw new Error("Ange artistens namn.");
  const slug = profileText(input.slug, 63, "Sluggen");
  if (!slug || !LABEL.test(slug)) throw new Error("Sluggen får bara innehålla små bokstäver a–z, siffror och bindestreck.");
  if (isReservedArtistName(slug)) throw new Error(`Sluggen ”${slug}” är reserverad för trakks.org. Välj en annan.`);
  const subdomain = profileText(input.subdomain, 63, "Subdomänen");
  if (subdomain && !LABEL.test(subdomain)) {
    throw new Error("Ange bara subdomänens namn före .trakks.org.");
  }
  if (subdomain && isReservedArtistName(subdomain)) {
    throw new Error(`Subdomänen ”${subdomain}” är reserverad för trakks.org. Välj en annan.`);
  }

  const tagline = profileText(input.tagline, 200, "Tagline");
  const bio = profileText(input.bio, 10000, "Biografin");
  const accentColor = profileText(input.accent_color, 7, "Accentfärgen");
  if (accentColor && !/^#[0-9a-f]{6}$/i.test(accentColor)) {
    throw new Error("Ange accentfärgen som en hexkod, till exempel #ffa733.");
  }

  const buildEnabled = input.build_enabled;
  if (buildEnabled !== undefined && typeof buildEnabled !== "boolean") {
    throw new Error("Publiceringsaktivering måste vara på eller av.");
  }

  const links = input.links ?? [];
  if (!Array.isArray(links) || links.length > 20) throw new Error("Ange högst 20 länkar.");
  const cleanLinks = links.map((link) => {
    const value = profileText(link, 2048, "Länken");
    if (!value || !/^https:\/\//i.test(value) || !URL.canParse(value)) {
      throw new Error("Varje länk måste vara en fullständig https-adress.");
    }
    return value;
  });
  return { name, slug, subdomain, tagline, bio, links: cleanLinks, accent_color: accentColor, build_enabled: buildEnabled };
}

function profileText(value, limit, label) {
  if (value == null) return null;
  if (typeof value !== "string" || value.length > limit) {
    throw new Error(label + " får innehålla högst " + limit + " tecken.");
  }
  if (value.includes("\0")) throw new Error(label + " innehåller ett ogiltigt tecken.");
  // NFC, so an å typed on a Mac is one letter (see scripts/artist-media.mjs).
  return value.normalize("NFC").trim() || null;
}
