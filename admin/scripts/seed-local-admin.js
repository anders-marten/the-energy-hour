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
  // A short, memorable passphrase is fine here: this only ever touches the local
  // Docker database. Rerunning the seed resets both accounts to it.
  const passphrase = "1234";
  const hash = await hashPassphrase(passphrase);
  const { rows: [admin] } = await client.query(
    "INSERT INTO energy_hour.admin_user(id,email,passphrase_hash,role) VALUES($1,$2,$3,'superadmin') " +
    "ON CONFLICT (email) DO UPDATE SET passphrase_hash = EXCLUDED.passphrase_hash RETURNING (xmax = 0) AS created",
    [randomUUID(), email, hash]
  );
  console.log((admin.created ? "Created local superadmin " : "Reset passphrase for ") + email);

  // A plain account for trying an editor's or owner's view. Invite it to a
  // workspace from the admin (or create it there through Skapa konto).
  const memberEmail = "kim@example.com";
  const { rows: [member] } = await client.query(
    "INSERT INTO energy_hour.admin_user(id,email,passphrase_hash,role) VALUES($1,$2,$3,'artist') " +
    "ON CONFLICT (email) DO UPDATE SET passphrase_hash = EXCLUDED.passphrase_hash RETURNING (xmax = 0) AS created",
    [randomUUID(), memberEmail, await hashPassphrase(passphrase)]
  );
  console.log((member.created ? "Created local account " : "Reset passphrase for ") + memberEmail);
} finally {
  await client.end();
}
