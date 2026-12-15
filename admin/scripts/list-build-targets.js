import { createProfileClient } from "./profile-database.js";
import { readMovedTracks } from "./moved-tracks.js";

const mode = process.argv[2];
if (mode !== undefined && mode !== "--onboarding" && mode !== "--bucket-policy-vars") {
  throw new Error("Usage: node admin/scripts/list-build-targets.js [--onboarding|--bucket-policy-vars]");
}

const client = createProfileClient();
await client.connect();
try {
  const { rows } = await client.query(
    "SELECT slug AS artist, slug <> 'the-energy-hour' AS profile " +
    "FROM energy_hour.artist WHERE build_enabled ORDER BY slug"
  );
  if (mode) {
    const include = rows.filter(({ profile }) => profile).map(({ artist }) => {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(artist) || artist.length > 63) {
        throw new Error("Invalid artist slug for onboarding: " + artist);
      }
      return {
        artist,
        profile: true,
        playlistKey: artist + "/playlist.json",
        lyricsKeyPattern: artist + "/lyrics/*",
        sitePath: "/" + artist + "/",
        originPrefix: "published/" + artist + "/"
      };
    });
    const output = mode === "--bucket-policy-vars"
      ? { media_policy_artist_slugs: include.map(({ artist }) => artist) }
      : { include };
    console.log(JSON.stringify(output));
  } else {
    // Follows the artist through the build matrix (scripts/moved-tracks.js).
    const moved = await readMovedTracks(client);
    console.log(JSON.stringify({
      include: rows.map((row) => moved.has(row.artist) ? { ...row, moved: moved.get(row.artist) } : row)
    }));
  }
} finally {
  await client.end();
}
