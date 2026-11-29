import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { hashPassphrase, isPassphraseHash } from "../src/passphrase.js";

function connectionString() {
  const value = process.env.ADMIN_OWNER_DATABASE_URL;
  if (!value) throw new Error("Set ADMIN_OWNER_DATABASE_URL to the database owner connection.");
  const url = new URL(value);
  if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new Error("Expected a PostgreSQL connection URL.");
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    const ca = process.env.PGSSLROOTCERT || url.searchParams.get("sslrootcert");
    if (!ca) throw new Error("Set PGSSLROOTCERT to the database CA certificate.");
    url.searchParams.set("sslmode", "verify-full");
    url.searchParams.set("sslrootcert", ca);
  }
  return url.href;
}

function readPassphrase() {
  // Bash restores terminal echo after each prompt. The passphrase travels
  // to Node over a private pipe and never becomes an argument or env var.
  return execFileSync("bash", ["-c", [
    "set +x",
    "set -e",
    "IFS= read -r -s -p 'New superadmin passphrase: ' first < /dev/tty",
    "printf '\\n' >&2",
    "IFS= read -r -s -p 'Confirm passphrase: ' second < /dev/tty",
    "printf '\\n' >&2",
    'if [[ -z "$first" || "$first" != "$second" ]]; then',
    "  printf 'Enter the same non-empty passphrase twice.\\n' >&2",
    "  exit 1",
    "fi",
    'printf "%s" "$first"'
  ].join("\n")], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}

async function main() {
  const [mode, extra] = process.argv.slice(2);
  if ((mode !== undefined && mode !== "--check") || extra !== undefined) {
    throw new Error("Usage: ADMIN_SUPERADMIN_EMAIL=… node admin/scripts/bootstrap-superadmin.js [--check]");
  }
  const email = process.env.ADMIN_SUPERADMIN_EMAIL?.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(email)) {
    throw new Error("Set ADMIN_SUPERADMIN_EMAIL to the intended superadmin's email address.");
  }

  const client = new pg.Client({ connectionString: connectionString(), connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    async function findAccount() {
      const { rows: [user] } = await client.query(
        "SELECT role, passphrase_hash FROM energy_hour.admin_user WHERE email=$1", [email]
      );
      return user;
    }

    let account = await findAccount();
    let created = false;
    if (!account && mode !== "--check") {
      let passphrase;
      try { passphrase = readPassphrase(); } catch {
        throw new Error("Superadmin creation requires matching passphrases entered in a terminal.");
      }
      const { rowCount } = await client.query(
        "INSERT INTO energy_hour.admin_user(id,email,passphrase_hash,role) VALUES($1,$2,$3,'superadmin') " +
        "ON CONFLICT (email) DO NOTHING",
        [randomUUID(), email, await hashPassphrase(passphrase)]
      );
      created = rowCount === 1;
      account = await findAccount();
    }

    if (!account) throw new Error("The intended superadmin is missing. Run the bootstrap before deploying admin.");
    if (account.role !== "superadmin" || !isPassphraseHash(account.passphrase_hash)) {
      throw new Error("The intended account is not a superadmin with a valid passphrase hash. The account was left untouched.");
    }
    console.log(created ? "First superadmin created." : "Configured superadmin verified.");
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
