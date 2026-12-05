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

  // A plain account for trying an editor's or owner's view. Invite it to a
  // workspace from the admin (or create it there through Skapa konto).
  const memberEmail = "kim@example.com";
  const { rowCount: memberCreated } = await client.query(
    "INSERT INTO energy_hour.admin_user(id,email,passphrase_hash,role) VALUES($1,$2,$3,'artist') " +
    "ON CONFLICT (email) DO NOTHING",
    [randomUUID(), memberEmail, await hashPassphrase("en lokal testfras for kim")]
  );
  console.log(memberCreated ? "Created local account " + memberEmail : "Local account already exists: " + memberEmail);
} finally {
  await client.end();
}
