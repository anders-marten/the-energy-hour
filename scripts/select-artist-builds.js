const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");

function readTargets() {
  const snapshot = process.env.ARTIST_BUILD_TARGETS_FILE;
  const raw = snapshot ? readFileSync(snapshot, "utf8") : execFileSync(
    process.execPath, ["admin/scripts/list-build-targets.js"], { cwd: root, encoding: "utf8" }
  );
  return JSON.parse(raw).include;
}

function selectTargets(event, versionsDir) {
  const all = event === "push" || event === "workflow_dispatch";
  if (!all && (event !== "schedule" || !versionsDir)) {
    throw new Error("Usage: node scripts/select-artist-builds.js push|workflow_dispatch|schedule [versions-dir]");
  }

  const targets = readTargets();
  if (all) return targets;
  return targets.filter(({ artist, profile, moved }) => {
    try {
      const script = profile ? "admin/scripts/build-artist-site.js" : "scripts/fetch-playlist-data.js";
      const current = execFileSync(process.execPath, [script, "--fingerprint"], {
        cwd: root,
        env: {
          ...process.env,
          ARTIST: artist,
          MOVED_TRACKS: JSON.stringify(moved || []),
          PLAYLIST_DATA_BASE_URL: process.env.PLAYLIST_DATA_BASE_URL || "http://127.0.0.1:8791/the-energy-hour-media-local"
        },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"]
      }).trim();
      if (!/^[0-9a-f]{64}$/.test(current)) throw new Error("Invalid fingerprint for " + artist);

      try {
        const previous = readFileSync(path.join(versionsDir, artist, "content-version.txt"), "utf8").trim();
        return previous !== current;
      } catch (error) {
        if (error.code === "ENOENT") return true;
        throw error;
      }
    } catch (error) {
      console.error(`Skipping scheduled build for ${artist}: ${error.stderr?.trim() || error.message}`);
      return false;
    }
  });
}

try {
  console.log(JSON.stringify({ include: selectTargets(process.argv[2], process.argv[3]) }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
