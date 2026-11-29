import { createProfileClient } from "./profile-database.js";

const client = createProfileClient();
await client.connect();
try {
  const { rows } = await client.query(
    "SELECT slug AS artist, slug <> 'the-energy-hour' AS profile " +
    "FROM energy_hour.artist WHERE build_enabled ORDER BY slug"
  );
  console.log(JSON.stringify({ include: rows }));
} finally {
  await client.end();
}
