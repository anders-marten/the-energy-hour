import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { hashPassphrase } from "../src/passphrase.js";

test("owners invite members, invitations become memberships and the artist limit holds", async (t) => {
  const run = randomUUID();
  const workspaceId = randomUUID();
  const path = "/api/workspaces/" + workspaceId;
  const passphrase = "integration-only-passphrase";
  const ownerUser = { id: randomUUID(), email: "owner-" + run + "@example.com" };
  const existingUser = { id: randomUUID(), email: "existing-" + run + "@example.com" };
  const invitedEmail = "invited-" + run + "@example.com";
  const emails = [ownerUser.email, existingUser.email, invitedEmail];
  const artistIds = [];
  const db = new pg.Pool({ connectionString: "postgresql://postgres:local-owner-password@127.0.0.1:5434/energy_hour" });
  Object.assign(process.env, {
    ADMIN_DATABASE_URL: "postgresql://energy_hour_app:apppw@127.0.0.1:5434/energy_hour",
    ADMIN_DATABASE_SSL: "off",
    ADMIN_SESSION_SECRET: "workspaces-local-test-session",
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
  async function signIn(user) {
    const { challengeId } = await request("POST", "/api/login/start", { body: { email: user.email, passphrase } });
    const line = log.mock.calls.map((call) => String(call.arguments[0])).findLast((text) => text.includes(user.email));
    const code = line.match(/(\d{6})$/)[1];
    user.cookie = (await request("POST", "/api/login/verify", { body: { challengeId, code } })).cookie;
  }

  try {
    await db.query("INSERT INTO energy_hour.workspace(id,name,artist_limit) VALUES($1,$2,1)", [workspaceId, "Testutrymme " + run]);
    for (const user of [ownerUser, existingUser]) {
      await db.query("INSERT INTO energy_hour.admin_user(id,email,passphrase_hash,role) VALUES($1,$2,$3,'artist')",
        [user.id, user.email, await hashPassphrase(passphrase)]);
    }
    await db.query("INSERT INTO energy_hour.workspace_member(workspace_id,user_id,role) VALUES($1,$2,'owner')", [workspaceId, ownerUser.id]);
    await signIn(ownerUser);
    await signIn(existingUser);

    const { workspaces } = await request("GET", "/api/workspaces", { cookie: ownerUser.cookie });
    assert.deepEqual(workspaces.map(({ id, role, artist_limit, slots_left }) => [id, role, artist_limit, slots_left]),
      [[workspaceId, "owner", 1, 1]]);

    // Invitations: validated, one pending per address, sent again at most once a minute.
    await request("POST", path + "/invites", { cookie: ownerUser.cookie, body: { email: "nope" }, status: 400 });
    const { invite } = await request("POST", path + "/invites", { cookie: ownerUser.cookie, body: { email: invitedEmail.toUpperCase() }, status: 201 });
    assert.deepEqual([invite.email, invite.role], [invitedEmail, "editor"]);
    assert.ok(log.mock.calls.some((call) => String(call.arguments[0]).includes("invitation for " + invitedEmail)));
    await request("POST", path + "/invites", { cookie: ownerUser.cookie, body: { email: invitedEmail }, status: 409 });
    await request("POST", path + "/invites", { cookie: ownerUser.cookie, body: { email: ownerUser.email }, status: 409 });
    await request("POST", path + "/invites/" + invite.id + "/resend", { cookie: ownerUser.cookie, status: 429 });
    await db.query("UPDATE energy_hour.workspace_invite SET sent_at=now() - interval '2 minutes' WHERE id=$1", [invite.id]);
    await request("POST", path + "/invites/" + invite.id + "/resend", { cookie: ownerUser.cookie });
    await request("POST", path + "/invites", { cookie: ownerUser.cookie, body: { email: existingUser.email, role: "owner" }, status: 201 });
    const listed = await request("GET", path + "/members", { cookie: ownerUser.cookie });
    assert.deepEqual(listed.members.map(({ email, role }) => [email, role]), [[ownerUser.email, "owner"]]);
    assert.deepEqual(listed.invites.map(({ email, role, invited_by }) => [email, role, invited_by]).sort(),
      [[existingUser.email, "owner", ownerUser.email], [invitedEmail, "editor", ownerUser.email]].sort());

    // An existing account gets the workspace the next time it opens the admin.
    const accepted = await request("GET", "/api/workspaces", { cookie: existingUser.cookie });
    assert.deepEqual(accepted.workspaces.map(({ id, role }) => [id, role]), [[workspaceId, "owner"]]);

    // Signing up needs a pending invitation and no account with the address.
    const good = { email: invitedEmail, passphrase: "a long enough passphrase" };
    await request("POST", "/api/signup", { body: { ...good, passphrase: "short" }, status: 400 });
    await request("POST", "/api/signup", { body: { ...good, email: "stranger-" + run + "@example.com" }, status: 409 });
    await request("POST", "/api/signup", { body: { ...good, email: existingUser.email }, status: 409 });
    const signedUp = await request("POST", "/api/signup", { body: good, status: 201 });
    const invited = await request("GET", "/api/workspaces", { cookie: signedUp.cookie });
    assert.deepEqual(invited.workspaces.map(({ id, role }) => [id, role]), [[workspaceId, "editor"]]);
    await request("POST", "/api/signup", { body: good, status: 409 });
    const after = await request("GET", path + "/members", { cookie: ownerUser.cookie });
    assert.deepEqual(after.invites, []);
    assert.deepEqual(after.members.map(({ email }) => email).sort(), [existingUser.email, invitedEmail, ownerUser.email].sort());

    // Editors neither see members nor invite.
    await request("GET", path + "/members", { cookie: signedUp.cookie, status: 403 });
    await request("POST", path + "/invites", { cookie: signedUp.cookie, body: { email: "x-" + run + "@example.com" }, status: 403 });

    // An owner registers artists within the limit, edits and cannot exceed it.
    const profile = { name: "Ägarens artist", slug: "agare-" + run };
    const { artist } = await request("POST", path + "/artists", { cookie: ownerUser.cookie, body: profile, status: 201 });
    artistIds.push(artist.id);
    await request("POST", path + "/artists", { cookie: signedUp.cookie, body: { name: "Nej", slug: "nej-" + run }, status: 403 });
    const full = await request("POST", path + "/artists", { cookie: ownerUser.cookie, body: { name: "Två", slug: "tva-" + run }, status: 409 });
    assert.match(full.error, /Alla 1 artistplatser/);
    await request("PUT", "/api/artists/" + artist.id, { cookie: ownerUser.cookie, body: { ...profile, name: "Nytt namn" } });
    await request("PUT", "/api/artists/" + artist.id, { cookie: signedUp.cookie, body: profile, status: 403 });
    const { workspace, artists } = await request("GET", path + "/artists", { cookie: signedUp.cookie });
    assert.deepEqual([workspace.artist_count, workspace.slots_left, artists.map(({ name }) => name)], [1, 0, ["Nytt namn"]]);
  } finally {
    await db.query("DELETE FROM energy_hour.artist WHERE id=ANY($1)", [artistIds]);
    await db.query("DELETE FROM energy_hour.workspace WHERE id=$1", [workspaceId]);
    await db.query("DELETE FROM energy_hour.admin_audit WHERE login_email_hash=ANY($1)",
      [emails.map((email) => createHash("sha256").update(email).digest("hex"))]);
    await db.query("DELETE FROM energy_hour.admin_user WHERE email=ANY($1)", [emails]);
    await db.end();
  }
});
