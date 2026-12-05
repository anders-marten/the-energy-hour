// Creates a workspace, or changes an existing one's artist limit, until
// Trakks admin has a superadmin view for it. The first owner is added as a
// member if the account exists, or invited (they sign up with that address
// in the admin; the script sends no email).
//
// Name the workspace after its owner ("Hjalmar"): the admin header shows the
// name as it is, under the member's role.
//
//   ADMIN_OWNER_DATABASE_URL=… node admin/scripts/create-workspace.js "Hjalmar" 3 hjalmar@example.com
//   ADMIN_OWNER_DATABASE_URL=… node admin/scripts/create-workspace.js --limit <workspace-id> 5
//
// Locally ADMIN_OWNER_DATABASE_URL defaults to the compose database.
import { randomUUID } from "node:crypto";
import pg from "pg";
import { normalizeEmail, validEmail } from "../src/workspace.js";

const LOCAL_OWNER = "postgresql://postgres:local-owner-password@127.0.0.1:5434/energy_hour";

function connectionString() {
  const url = new URL(process.env.ADMIN_OWNER_DATABASE_URL || LOCAL_OWNER);
  if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new Error("Expected a PostgreSQL connection URL.");
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    const ca = process.env.PGSSLROOTCERT || url.searchParams.get("sslrootcert");
    if (!ca) throw new Error("Set PGSSLROOTCERT to the database CA certificate.");
    url.searchParams.set("sslmode", "verify-full");
    url.searchParams.set("sslrootcert", ca);
  }
  return url.href;
}

function limitArgument(value) {
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 0 || limit > 1000) throw new Error("The artist limit must be a whole number from 0.");
  return limit;
}

async function main() {
  const args = process.argv.slice(2);
  const client = new pg.Client({ connectionString: connectionString(), connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    if (args[0] === "--limit") {
      const [, id, value] = args;
      const { rows: [workspace] } = await client.query(
        "UPDATE energy_hour.workspace SET artist_limit=$2 WHERE id=$1 RETURNING name, artist_limit", [id, limitArgument(value)]
      );
      if (!workspace) throw new Error("No workspace has that id.");
      console.log(`${workspace.name}: artist limit ${workspace.artist_limit}.`);
      return;
    }

    const [name, value, ownerArgument, extra] = args;
    if (!name?.trim() || value === undefined || extra !== undefined) {
      throw new Error('Usage: node admin/scripts/create-workspace.js "<name>" <artist limit> [owner email]');
    }
    const limit = limitArgument(value);
    const ownerEmail = ownerArgument === undefined ? null : normalizeEmail(ownerArgument);
    if (ownerEmail !== null && !validEmail(ownerEmail)) throw new Error("The owner email is not a valid address.");

    await client.query("BEGIN");
    const id = randomUUID();
    await client.query("INSERT INTO energy_hour.workspace(id,name,artist_limit) VALUES($1,$2,$3)", [id, name.trim(), limit]);
    let owner = "no owner yet";
    if (ownerEmail) {
      const { rows: [user] } = await client.query("SELECT id FROM energy_hour.admin_user WHERE email=$1", [ownerEmail]);
      if (user) {
        await client.query("INSERT INTO energy_hour.workspace_member(workspace_id,user_id,role) VALUES($1,$2,'owner')", [id, user.id]);
        owner = `${ownerEmail} is its owner`;
      } else {
        await client.query(
          "INSERT INTO energy_hour.workspace_invite(id,workspace_id,email,role) VALUES($1,$2,$3,'owner')", [randomUUID(), id, ownerEmail]
        );
        owner = `${ownerEmail} is invited as owner and signs up in the admin with that address`;
      }
    }
    await client.query("COMMIT");
    console.log(`Created ${name.trim()} (${id}) with ${limit} artist places; ${owner}.`);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
