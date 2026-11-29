const LABEL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function validateArtistProfile(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Artistprofilen måste vara ett objekt.");
  }

  const name = profileText(input.name, 120, "Namnet");
  if (!name) throw new Error("Ange artistens namn.");
  const slug = profileText(input.slug, 63, "Sluggen");
  if (!slug || !LABEL.test(slug)) throw new Error("Sluggen får bara innehålla små bokstäver a–z, siffror och bindestreck.");
  const subdomain = profileText(input.subdomain, 63, "Subdomänen");
  if (subdomain && !LABEL.test(subdomain)) {
    throw new Error("Ange bara subdomänens namn före .trakks.org.");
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
  return value.trim() || null;
}
