import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";

const slug = process.env.ARTIST || "the-energy-hour";
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error("Invalid ARTIST: " + slug);
const client = new pg.Client({
  connectionString: process.env.ARTIST_PROFILE_DATABASE_URL ||
    "postgresql://energy_hour_app:apppw@127.0.0.1:5434/energy_hour",
  connectionTimeoutMillis: 5000
});
await client.connect();
let profile;
try {
  const { rows } = await client.query(
    "SELECT slug, name, site_url, subdomain, tagline, bio, links, accent_color FROM energy_hour.artist WHERE slug=$1",
    [slug]
  );
  [profile] = rows;
  if (!profile) throw new Error("Artist profile not found: " + slug);
} finally {
  await client.end();
}

// Each build step runs in its own Node process. Pass the same snapshot
// through the fetch, HTML, and track-page generators.
const directory = await mkdtemp(path.join(tmpdir(), "artist-profile-"));
try {
  const profileFile = path.join(directory, "profile.json");
  await writeFile(profileFile, JSON.stringify(profile), { mode: 0o600 });
  const localMediaBase = "http://127.0.0.1:8791/the-energy-hour-media-local";
  const dataBase = process.env.PLAYLIST_DATA_BASE_URL;
  const child = spawn("npm", ["run", "build"], {
    cwd: new URL("../../", import.meta.url),
    env: {
      ...process.env,
      ARTIST: slug,
      ARTIST_PROFILE_FILE: profileFile,
      PLAYLIST_DATA_BASE_URL: dataBase || localMediaBase,
      ...(!dataBase && !process.env.VITE_MEDIA_BASE_URL ? { VITE_MEDIA_BASE_URL: localMediaBase } : {})
    },
    stdio: "inherit"
  });
  const [code, signal] = await once(child, "exit");
  if (signal) throw new Error("Site build terminated by " + signal);
  process.exitCode = code;
} finally {
  await rm(directory, { recursive: true, force: true });
}
