import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { hashPassphrase } from "../src/passphrase.js";

test("a forgotten passphrase is replaced through a single-use emailed link", async (t) => {
  const user = { id: randomUUID(), email: "reset-" + randomUUID() + "@example.com" };
  const oldPassphrase = "integration-old-passphrase";
  const newPassphrase = "integration-new-passphrase";
  const db = new pg.Pool({ connectionString: "postgresql://postgres:local-owner-password@127.0.0.1:5434/energy_hour" });
  Object.assign(process.env, {
    ADMIN_DATABASE_URL: "postgresql://energy_hour_app:apppw@127.0.0.1:5434/energy_hour",
    ADMIN_DATABASE_SSL: "off",
    ADMIN_SESSION_SECRET: "reset-local-test-session",
    ADMIN_LOCAL_DEV: "1",
    ADMIN_TRAKKS_ORIGIN: "http://127.0.0.1:9"
  });
  delete process.env.ADMIN_TEM_SECRET_KEY;
  const { handle } = await import("../src/handler.js");
  const log = t.mock.method(console, "log", () => {});

  async function request(httpMethod, url, { body, cookie, status = 200 } = {}) {
    const response = await handle({ httpMethod, path: url, headers: cookie ? { cookie } : {}, body: JSON.stringify(body ?? {}) });
    assert.equal(response.statusCode, status, httpMethod + " " + url + ": " + response.body);
    return { ...JSON.parse(response.body || "{}"), cookie: response.headers["Set-Cookie"]?.split(";")[0] };
  }
  const logged = (text) => log.mock.calls.map((call) => String(call.arguments[0])).filter((line) => line.includes(text));
  function linkToken() {
    const url = new URL(logged("passphrase reset link for " + user.email).at(-1).split(": ")[1]);
    return new URLSearchParams(url.hash.split("?")[1]).get("token");
  }
  async function signIn(passphrase, status = 200) {
    const { challengeId } = await request("POST", "/api/login/start", { body: { email: user.email, passphrase }, status });
    if (status !== 200) return null;
    const code = logged("sign-in code for " + user.email).at(-1).match(/(\d{6})$/)[1];
    return (await request("POST", "/api/login/verify", { body: { challengeId, code } })).cookie;
  }

  try {
    await db.query("INSERT INTO energy_hour.admin_user(id,email,passphrase_hash,role) VALUES($1,$2,$3,'artist')",
      [user.id, user.email, await hashPassphrase(oldPassphrase)]);
    const oldSession = await signIn(oldPassphrase);
    await request("GET", "/api/session", { cookie: oldSession });

    // The answer never says whether the address has an account.
    await request("POST", "/api/passphrase/forgot", { body: { email: "nobody-" + randomUUID() + "@example.com" } });
    await request("POST", "/api/passphrase/forgot", { body: { email: "nope" }, status: 400 });
    await request("POST", "/api/passphrase/forgot", { body: { email: user.email.toUpperCase() } });
    const first = linkToken();

    // A second request right away sends nothing; later, a new link replaces the first.
    await request("POST", "/api/passphrase/forgot", { body: { email: user.email } });
    assert.equal(logged("passphrase reset link for " + user.email).length, 1);
    await db.query("UPDATE energy_hour.admin_passphrase_reset SET created_at=created_at - interval '3 minutes' WHERE user_id=$1", [user.id]);
    await request("POST", "/api/passphrase/forgot", { body: { email: user.email } });
    const second = linkToken();
    assert.notEqual(first, second);
    await request("POST", "/api/passphrase/reset", { body: { token: first, passphrase: newPassphrase }, status: 410 });

    // Too short a passphrase leaves the link usable.
    await request("POST", "/api/passphrase/reset", { body: { token: second, passphrase: "short" }, status: 400 });
    const { cookie: newSession } = await request("POST", "/api/passphrase/reset", { body: { token: second, passphrase: newPassphrase } });
    await request("POST", "/api/passphrase/reset", { body: { token: second, passphrase: newPassphrase }, status: 410 });
    assert.ok(logged("passphrase changed for " + user.email).length);

    // The new session works, the old one is signed out, and only the new passphrase signs in.
    assert.equal((await request("GET", "/api/session", { cookie: newSession })).email, user.email);
    await request("GET", "/api/session", { cookie: oldSession, status: 401 });
    await signIn(oldPassphrase, 401);
    await request("GET", "/api/session", { cookie: await signIn(newPassphrase) });

    // An expired link is refused.
    await db.query("UPDATE energy_hour.admin_passphrase_reset SET created_at=created_at - interval '1 hour' WHERE user_id=$1", [user.id]);
    await request("POST", "/api/passphrase/forgot", { body: { email: user.email } });
    const third = linkToken();
    await db.query("UPDATE energy_hour.admin_passphrase_reset SET expires_at=now() - interval '1 second' WHERE user_id=$1", [user.id]);
    await request("POST", "/api/passphrase/reset", { body: { token: third, passphrase: newPassphrase }, status: 410 });
  } finally {
    await db.query("DELETE FROM energy_hour.admin_audit WHERE login_email_hash=encode(sha256(convert_to($1,'UTF8')),'hex')", [user.email]);
    await db.query("DELETE FROM energy_hour.admin_user WHERE id=$1", [user.id]);
    await db.end();
  }
});
