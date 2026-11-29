import pg from "pg";

export function createProfileClient() {
  const databaseUrl = new URL(process.env.ARTIST_PROFILE_DATABASE_URL ||
    "postgresql://energy_hour_app:apppw@127.0.0.1:5434/energy_hour");
  const isLocal = ["127.0.0.1", "localhost", "[::1]"].includes(databaseUrl.hostname);
  const ca = process.env.ARTIST_PROFILE_DATABASE_CA;
  if (!isLocal) {
    if (!ca) throw new Error("Set ARTIST_PROFILE_DATABASE_CA for a remote profile database.");
    // Connection-string SSL options otherwise override the pg ssl object.
    for (const option of ["ssl", "sslmode", "sslrootcert", "sslcert", "sslkey", "uselibpqcompat"]) {
      databaseUrl.searchParams.delete(option);
    }
  }
  return new pg.Client({
    connectionString: databaseUrl.href,
    ssl: isLocal ? undefined : { ca: ca.replace(/\\n/g, "\n"), rejectUnauthorized: true },
    connectionTimeoutMillis: 5000
  });
}
