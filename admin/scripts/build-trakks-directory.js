import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createProfileClient } from "./profile-database.js";

const output = process.argv[2] || "dist-trakks";
const trakksOrigin = process.env.TRAKKS_DIRECTORY_ARTIST_ORIGIN || "https://trakks.org";
const legacyOrigin = process.env.TRAKKS_DIRECTORY_LEGACY_ORIGIN || "https://the-energy-hour.com";
const escape = (value) => String(value).replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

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
  return { ...profile, href: legacy ? "https://the-energy-hour.com/" : path };
}))).filter(Boolean);

const cards = artists.map(({ name, tagline, bio, accent_color, href }) => {
  const description = tagline || bio?.split(/\r?\n\s*\r?\n/, 1)[0];
  const accent = /^#[a-f0-9]{6}$/i.test(accent_color || "") ? accent_color : "#ad9472";
  return `<li><a href="${escape(href)}" style="--accent:${accent}">
    <h2>${escape(name)}</h2>
    ${description ? `<p>${escape(description)}</p>` : ""}
    <span>Utforska musiken <span aria-hidden="true">↗</span></span>
  </a></li>`;
}).join("\n");

const html = `<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Upptäck artisterna och deras musik på Trakks.">
  <link rel="canonical" href="https://trakks.org/">
  <title>Artister · Trakks</title>
  <style>
    :root { color-scheme: dark; font-family: system-ui, sans-serif; background: #171611; color: #f7f1e7; }
    body { margin: 0; }
    main { max-width: 70rem; margin: auto; padding: clamp(2rem, 8vw, 6rem) clamp(1.25rem, 5vw, 4rem); }
    header { margin-bottom: clamp(2rem, 5vw, 4rem); }
    h1 { font-family: Georgia, serif; font-size: clamp(4rem, 12vw, 9rem); line-height: .96; letter-spacing: -.075em; margin: 0 0 1rem; }
    p { color: #d3c8b9; line-height: 1.55; }
    ul { list-style: none; padding: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr)); gap: 1rem; }
    li { display: flex; }
    a { color: inherit; text-decoration: none; box-sizing: border-box; padding: 1.5rem; border: 1px solid #625746; border-top: .3rem solid var(--accent); background: #26231d; border-radius: .7rem; width: 100%; display: flex; flex-direction: column; }
    a:hover, a:focus-visible { background: #332d25; outline: 2px solid #f7f1e7; outline-offset: 3px; }
    h2 { font-family: Georgia, serif; font-weight: normal; font-size: 2rem; margin: 0 0 .75rem; }
    a p { margin: 0 0 1.25rem; }
    a > span { margin-top: auto; font-weight: 650; }
  </style>
</head>
<body>
  <main>
    <header>
      <h1>Trakks</h1>
      <p>Upptäck artisterna och deras musik.</p>
    </header>
    ${cards ? `<ul aria-label="Artister">\n${cards}\n</ul>` : "<p>Här visas artisterna när deras musik är publicerad.</p>"}
  </main>
</body>
</html>
`;

await mkdir(output, { recursive: true });
await writeFile(join(output, "index.html"), html);
console.log(`Rendered ${artists.length} published artists.`);
