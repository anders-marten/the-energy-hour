import { randomUUID } from "node:crypto";
import pg from "pg";
import { hashPassphrase } from "../src/passphrase.js";

// Only seed the local Docker database. Production accounts are provisioned separately.
const client = new pg.Client({
  connectionString: "postgresql://postgres:local-owner-password@127.0.0.1:5434/energy_hour"
});
await client.connect();
try {
  const email = "admin@example.com";
  const hash = await hashPassphrase("local-dev-passphrase");
  const { rowCount } = await client.query(
    "INSERT INTO energy_hour.admin_user(id,email,passphrase_hash,role) VALUES($1,$2,$3,'superadmin') " +
    "ON CONFLICT (email) DO NOTHING",
    [randomUUID(), email, hash]
  );
  console.log(rowCount ? "Created local superadmin " + email : "Local account already exists: " + email);
} finally {
  await client.end();
}
