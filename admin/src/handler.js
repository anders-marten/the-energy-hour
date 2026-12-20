import pg from "pg";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { S3Client, PutObjectCommand, HeadObjectCommand, GetObjectCommand, DeleteObjectsCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  MAX_BODY_BYTES, createSession, verifySession, sessionIssuedAt, validateTrackUpdate, randomChallengeCode, challengeHash,
  ValidationError, sha256Hex, assertUploadSize, validateAudioBuffer, validateImageBuffer,
  securityHeaders, loginThrottled, LOGIN_FAILURE_WINDOW_MINUTES, artistPublication, artistDeletionRefusal,
  coverPreviewKey, insertByReleaseDate, LINKED_TYPES, searchPatterns,
  validateSceneImage, validateImageOrder, validateImageFocus
} from "./service.js";
import { verifyPassphrase, hashPassphrase } from "./passphrase.js";
import { validateArtistProfile } from "./artist-profile.js";
import { buildInviteEmail } from "./invite-email.js";
import { buildSignInEmail } from "./sign-in-email.js";
import { buildResetEmail, buildPassphraseChangedEmail } from "./passphrase-email.js";
import {
  validateInvite, validateSignup, effectiveRole, artistSlotsLeft, inviteResendWait, normalizeEmail, INVITE_RESEND_SECONDS,
  validEmail, validateNewPassphrase, RESET_LINK_MINUTES, RESET_REQUEST_SECONDS, RESET_REQUESTS_PER_HOUR, RESET_TOKEN_PATTERN
} from "./workspace.js";
import { timesMatchLyrics } from "../public/lyric-times.js";

const {
  LEGACY_ARTIST, MAX_SCENE_IMAGES, playlistKey, playlistLock, lyricsLocation, publishedImages, publishedLyricTimes, queryTrackImages, writePlaylist, createBuildSignal
} = await import(
  existsSync(new URL("./artist-media.mjs", import.meta.url)) ? "./artist-media.mjs" : "../../scripts/artist-media.mjs"
);

// Starts a rebuild of the pages once the request that changed them is done.
const buildSignal = createBuildSignal();

const adminHtml = readFileSync(new URL("../public/admin.html", import.meta.url), "utf8");

// What makes the admin installable as a web app (iPhone home screen,
// Chrome's "Install"): the manifest and the Trakks icons. The old
// icon addresses answer with the new images, for apps installed before the
// change. Public like admin.html itself, and read once like it.
const STATIC_FILES = new Map([
  // Fetched anew with every admin.html, which it has to match.
  ["/lyric-times.js", { type: "text/javascript; charset=utf-8", file: "lyric-times.js", cache: "no-cache" }],
  ["/manifest.webmanifest", { type: "application/manifest+json", file: "manifest.webmanifest" }],
  ...[32, 180, 192, 512].flatMap((size) => [`/icons/trakks-shards-${size}.png`, `/icons/trakks-${size}.png`, `/icons/icon-${size}.png`]
    .map((path) => [path, { type: "image/png", file: `icons/trakks-shards-${size}.png` }]))
].map(([path, entry]) => [path, { ...entry, bytes: readFileSync(new URL(`../public/${entry.file}`, import.meta.url)) }]));

function required(name) {
  if (!process.env[name]) throw new Error(`${name} is not set.`);
  return process.env[name];
}

function decodeBody(event) {
  const body = event.body || "";
  return event.isBase64Encoded ? Buffer.from(body, "base64") : Buffer.from(body);
}

function baseHeaders() {
  return securityHeaders({
    adminOrigin: process.env.ADMIN_ORIGIN || "https://admin.the-energy-hour.com",
    s3Endpoint: process.env.ADMIN_S3_ENDPOINT
  });
}

function json(statusCode, body, extra = {}) {
  return {
    statusCode,
    headers: { ...baseHeaders(), "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
    body: body === undefined ? "" : JSON.stringify(body)
  };
}

let pool;
function getPool() {
  if (!pool) {
    pool = new pg.Pool({
      connectionString: required("ADMIN_DATABASE_URL"),
      ssl: process.env.ADMIN_DATABASE_SSL === "off" ? false : {
        rejectUnauthorized: true,
        ...(process.env.ADMIN_DATABASE_CA ? { ca: process.env.ADMIN_DATABASE_CA.replace(/\\n/g, "\n") } : {})
      },
      max: 2,
      statement_timeout: 5000,
      connectionTimeoutMillis: 5000
    });
  }
  return pool;
}

let s3;
function getS3() {
  if (!s3) {
    s3 = new S3Client({
      region: required("ADMIN_S3_REGION"),
      endpoint: required("ADMIN_S3_ENDPOINT"),
      forcePathStyle: true,
      credentials: {
        accessKeyId: required("ADMIN_S3_ACCESS_KEY"),
        secretAccessKey: required("ADMIN_S3_SECRET_KEY")
      },
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED"
    });
  }
  return s3;
}

const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function auth(event) {
  const raw = String(event.headers?.cookie || event.headers?.Cookie || "");
  const match = raw.match(/(?:^|;\s*)the_energy_hour_admin=([^;]+)/);
  if (!match) return null;
  let token;
  try { token = decodeURIComponent(match[1]); } catch { return null; }
  const session = verifySession(required("ADMIN_SESSION_SECRET"), token);
  if (!session || !UUID_PATTERN.test(session.userId)) return null;
  const { rows: [user] } = await getPool().query(
    "SELECT id, email, role, passphrase_changed_at FROM energy_hour.admin_user WHERE id=$1", [session.userId]
  );
  // A passphrase change signs out every session issued before it.
  if (!user || (user.passphrase_changed_at && sessionIssuedAt(session) < user.passphrase_changed_at.getTime())) return null;
  return { id: user.id, email: user.email, role: user.role };
}

async function sendEmail(email, code) {
  // Locally, serve-local.js never sets this secret (only production has it,
  // via Terraform), so the sign-in code is just logged for the operator to
  // read instead of actually being emailed.
  if (process.env.ADMIN_LOCAL_DEV && !process.env.ADMIN_TEM_SECRET_KEY) {
    console.log(`[local dev] sign-in code for ${email}: ${code}`);
    return;
  }
  await sendMail(email, buildSignInEmail(code));
}

// The invitation names the workspace and the role, and says how to get in:
// sign up in the admin with this address (or sign in, for an account that
// already exists). It is bound to the address, so there is no link token.
// It links to the Trakks Admin address, whichever domain the inviter used.
async function sendInviteEmail(email, workspaceName, role, inviterEmail) {
  if (process.env.ADMIN_LOCAL_DEV && !process.env.ADMIN_TEM_SECRET_KEY) {
    console.log(`[local dev] invitation for ${email} to ${workspaceName} as ${role}`);
    return;
  }
  await sendMail(email, buildInviteEmail({ email, workspaceName, role, inviterEmail, adminOrigin: linkOrigin() }));
}

// Links in emails go to the Trakks Admin address, whichever domain was used.
function linkOrigin() {
  return process.env.ADMIN_INVITE_ORIGIN || (process.env.ADMIN_LOCAL_DEV ? "http://127.0.0.1:4174" : "https://admin.trakks.org");
}

async function sendMail(email, { subject, text, html }) {
  const projectId = required("ADMIN_TEM_PROJECT_ID");
  const secret = required("ADMIN_TEM_SECRET_KEY");
  const from = required("ADMIN_TEM_FROM");
  const region = process.env.ADMIN_TEM_REGION || "fr-par";
  const response = await fetch(`https://api.scaleway.com/transactional-email/v1alpha1/regions/${region}/emails`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Auth-Token": secret },
    body: JSON.stringify({
      project_id: projectId,
      from: { name: "Trakks Admin", email: from },
      to: [{ name: email, email }],
      subject, text, html
    }),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`TEM returned ${response.status}`);
}

async function loginStart(event) {
  const bytes = decodeBody(event);
  if (bytes.length > MAX_BODY_BYTES) return json(413, { error: "Request too large." });
  let input;
  try { input = JSON.parse(bytes.toString("utf8")); } catch { return json(400, { error: "Invalid JSON." }); }

  const email = String(input?.email || "").trim().toLowerCase();
  const passphrase = String(input?.passphrase || "");
  const emailHash = createHash("sha256").update(email).digest("hex");
  const id = randomUUID();
  const code = randomChallengeCode();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    // Serialize the failure check and audit insert for one email across instances.
    await client.query("SELECT pg_advisory_xact_lock(132, hashtext($1))", [emailHash]);
    const { rows: [{ failures }] } = await client.query(
      "SELECT count(*)::int AS failures FROM energy_hour.admin_audit " +
      "WHERE action='login-denied' AND login_email_hash=$1 AND created_at > now() - make_interval(mins => $2)",
      [emailHash, LOGIN_FAILURE_WINDOW_MINUTES]
    );
    if (loginThrottled(failures)) {
      await client.query("ROLLBACK");
      return json(429, { error: "För många försök. Vänta en stund och försök igen." }, { "Retry-After": String(LOGIN_FAILURE_WINDOW_MINUTES * 60) });
    }
    const { rows: [user] } = await client.query(
      "SELECT id, passphrase_hash FROM energy_hour.admin_user WHERE email=$1", [email]
    );
    if (!await verifyPassphrase(passphrase, user?.passphrase_hash)) {
      await client.query(
        "INSERT INTO energy_hour.admin_audit(id,action,login_email_hash) VALUES($1,'login-denied',$2)",
        [randomUUID(), emailHash]
      );
      await client.query("COMMIT");
      return json(401, { error: "Fel e-post eller lösenord." });
    }
    await client.query(
      "INSERT INTO energy_hour.admin_login_challenge(id,user_id,email_hash,code_hash,expires_at) " +
      "VALUES ($1,$2,$3,$4,now()+interval '10 minutes')",
      [id, user.id, emailHash, challengeHash(required("ADMIN_SESSION_SECRET"), id, code)]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  await sendEmail(email, code);
  return json(200, { challengeId: id });
}

async function loginVerify(event) {
  const bytes = decodeBody(event);
  if (bytes.length > MAX_BODY_BYTES) return json(413, { error: "Request too large." });
  let input;
  try { input = JSON.parse(bytes.toString("utf8")); } catch { return json(400, { error: "Invalid JSON." }); }

  const id = String(input?.challengeId || "");
  const code = String(input?.code || "");
  if (!UUID_PATTERN.test(id) || !/^\d{6}$/.test(code)) return json(400, { error: "Skriv koden med sex siffror." });

  const secret = required("ADMIN_SESSION_SECRET");
  // One update reserves an attempt or consumes the challenge. Parallel
  // requests cannot redeem the same code twice or bypass the attempt cap.
  const { rows: [challenge] } = await getPool().query(
    "UPDATE energy_hour.admin_login_challenge " +
    "SET attempts=attempts + CASE WHEN code_hash=$2 THEN 0 ELSE 1 END, " +
    "consumed_at=CASE WHEN code_hash=$2 THEN now() ELSE NULL END " +
    "WHERE id=$1 AND user_id IS NOT NULL AND consumed_at IS NULL AND expires_at > now() AND attempts < 5 " +
    "RETURNING user_id, consumed_at",
    [id, challengeHash(secret, id, code)]
  );
  if (!challenge) {
    const { rowCount } = await getPool().query(
      "SELECT 1 FROM energy_hour.admin_login_challenge " +
      "WHERE id=$1 AND user_id IS NOT NULL AND consumed_at IS NULL AND expires_at > now() AND attempts >= 5", [id]
    );
    return rowCount
      ? json(429, { error: "För många felaktiga koder. Skicka en ny kod." })
      : json(401, { error: "Koden har gått ut. Skicka en ny kod." });
  }
  if (!challenge.consumed_at) return json(401, { error: "Fel kod. Försök igen." });
  return json(200, { ok: true }, { "Set-Cookie": sessionCookie(challenge.user_id) });
}

function sessionCookie(userId, now = Date.now()) {
  const session = createSession(required("ADMIN_SESSION_SECRET"), userId, now);
  // Secure requires HTTPS; serve-local.js runs over plain HTTP, so browsers
  // would otherwise refuse to store the cookie there.
  const secure = process.env.ADMIN_LOCAL_DEV ? "" : " Secure;";
  return `the_energy_hour_admin=${encodeURIComponent(session)};${secure} HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`;
}

// Someone with a pending invitation creates an account with the invited
// address and a passphrase of their own, and is signed in at once. There is
// no emailed code: a deliberate shortcut while Trakks admin is a prototype
// (the address is not proven). Failed attempts count toward the same
// throttle as sign-in.
async function signup(event) {
  const bytes = decodeBody(event);
  if (bytes.length > MAX_BODY_BYTES) return json(413, { error: "Request too large." });
  let input;
  try { input = JSON.parse(bytes.toString("utf8")); } catch { return json(400, { error: "Invalid JSON." }); }
  let email, passphrase;
  try { ({ email, passphrase } = validateSignup(input)); } catch (error) { return json(400, { error: error.message }); }

  const emailHash = createHash("sha256").update(email).digest("hex");
  const hash = await hashPassphrase(passphrase);
  const userId = randomUUID();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(132, hashtext($1))", [emailHash]);
    const { rows: [{ failures }] } = await client.query(
      "SELECT count(*)::int AS failures FROM energy_hour.admin_audit " +
      "WHERE action='login-denied' AND login_email_hash=$1 AND created_at > now() - make_interval(mins => $2)",
      [emailHash, LOGIN_FAILURE_WINDOW_MINUTES]
    );
    if (loginThrottled(failures)) {
      await client.query("ROLLBACK");
      return json(429, { error: "För många försök. Försök igen senare." }, { "Retry-After": String(LOGIN_FAILURE_WINDOW_MINUTES * 60) });
    }
    const { rows: [existing] } = await client.query("SELECT 1 FROM energy_hour.admin_user WHERE email=$1", [email]);
    const { rows: [invite] } = await client.query("SELECT 1 FROM energy_hour.workspace_invite WHERE email=$1 LIMIT 1", [email]);
    if (existing || !invite) {
      await client.query(
        "INSERT INTO energy_hour.admin_audit(id,action,login_email_hash) VALUES($1,'login-denied',$2)",
        [randomUUID(), emailHash]
      );
      await client.query("COMMIT");
      return json(409, { error: existing
        ? "Det finns redan ett konto med den adressen. Logga in i stället."
        : "Det finns ingen väntande inbjudan till den adressen." });
    }
    await client.query(
      "INSERT INTO energy_hour.admin_user(id,email,passphrase_hash,role) VALUES($1,$2,$3,'artist')",
      [userId, email, hash]
    );
    await acceptInvites(client, { id: userId, email });
    await client.query(
      "INSERT INTO energy_hour.admin_audit(id,action,login_email_hash) VALUES($1,'signup',$2)",
      [randomUUID(), emailHash]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return json(201, { ok: true }, { "Set-Cookie": sessionCookie(userId) });
}

// Forgotten passphrase, step one: email a single-use link. The answer is the
// same whether or not the address has an account, and requests for one
// account are spaced out so the endpoint cannot be used to flood a mailbox.
async function passphraseForgot(event) {
  const bytes = decodeBody(event);
  if (bytes.length > MAX_BODY_BYTES) return json(413, { error: "Request too large." });
  let input;
  try { input = JSON.parse(bytes.toString("utf8")); } catch { return json(400, { error: "Invalid JSON." }); }
  const email = normalizeEmail(input?.email);
  if (!validEmail(email)) return json(400, { error: "Skriv en giltig e-postadress." });

  const emailHash = createHash("sha256").update(email).digest("hex");
  const token = randomBytes(32).toString("base64url");
  let send = false;
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(132, hashtext($1))", [emailHash]);
    const { rows: [user] } = await client.query("SELECT id FROM energy_hour.admin_user WHERE email=$1", [email]);
    if (user) {
      const { rows: [recent] } = await client.query(
        "SELECT count(*)::int AS hour, " +
        "count(*) FILTER (WHERE created_at > now() - make_interval(secs => $2))::int AS latest " +
        "FROM energy_hour.admin_passphrase_reset WHERE user_id=$1 AND created_at > now() - interval '1 hour'",
        [user.id, RESET_REQUEST_SECONDS]
      );
      if (!recent.latest && recent.hour < RESET_REQUESTS_PER_HOUR) {
        // Only the newest link works.
        await client.query(
          "UPDATE energy_hour.admin_passphrase_reset SET consumed_at=now() WHERE user_id=$1 AND consumed_at IS NULL",
          [user.id]
        );
        await client.query(
          "INSERT INTO energy_hour.admin_passphrase_reset(id,user_id,token_hash,expires_at) " +
          "VALUES ($1,$2,$3,now()+make_interval(mins => $4))",
          [randomUUID(), user.id, sha256Hex(token), RESET_LINK_MINUTES]
        );
        await client.query(
          "INSERT INTO energy_hour.admin_audit(id,action,login_email_hash) VALUES($1,'passphrase-reset-requested',$2)",
          [randomUUID(), emailHash]
        );
        send = true;
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  if (send) {
    const mail = buildResetEmail({ email, adminOrigin: linkOrigin(), token, minutes: RESET_LINK_MINUTES });
    if (process.env.ADMIN_LOCAL_DEV && !process.env.ADMIN_TEM_SECRET_KEY) {
      console.log(`[local dev] passphrase reset link for ${email}: ${mail.url}`);
    } else {
      await sendMail(email, mail);
    }
  }
  return json(200, { ok: true });
}

// Forgotten passphrase, step two: the link's token and a new passphrase.
// Redeeming the link proves the mailbox, as the emailed sign-in code does, so
// the person is signed in; every other session is signed out.
async function passphraseReset(event) {
  const bytes = decodeBody(event);
  if (bytes.length > MAX_BODY_BYTES) return json(413, { error: "Request too large." });
  let input;
  try { input = JSON.parse(bytes.toString("utf8")); } catch { return json(400, { error: "Invalid JSON." }); }
  const token = String(input?.token || "");
  let passphrase;
  try { passphrase = validateNewPassphrase(input?.passphrase); } catch (error) { return json(400, { error: error.message }); }
  const expired = json(410, { error: "Länken har gått ut eller redan använts. Be om en ny." });
  if (!RESET_TOKEN_PATTERN.test(token)) return expired;

  const hash = await hashPassphrase(passphrase);
  const now = Date.now();
  let user;
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const { rows: [reset] } = await client.query(
      "UPDATE energy_hour.admin_passphrase_reset SET consumed_at=now() " +
      "WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at > now() RETURNING user_id",
      [sha256Hex(token)]
    );
    if (!reset) {
      await client.query("ROLLBACK");
      return expired;
    }
    ({ rows: [user] } = await client.query(
      "UPDATE energy_hour.admin_user SET passphrase_hash=$2, passphrase_changed_at=$3 WHERE id=$1 RETURNING id, email",
      [reset.user_id, hash, new Date(now)]
    ));
    await client.query(
      "INSERT INTO energy_hour.admin_audit(id,action,login_email_hash) VALUES($1,'passphrase-reset',$2)",
      [randomUUID(), createHash("sha256").update(user.email).digest("hex")]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  if (process.env.ADMIN_LOCAL_DEV && !process.env.ADMIN_TEM_SECRET_KEY) {
    console.log(`[local dev] passphrase changed for ${user.email}`);
  } else {
    try {
      await sendMail(user.email, buildPassphraseChangedEmail({ email: user.email }));
    } catch (error) {
      // The new passphrase is already saved; the notice is a courtesy.
      console.error("Passphrase change notice failed", error);
    }
  }
  return json(200, { ok: true }, { "Set-Cookie": sessionCookie(user.id, now) });
}

// Turns the pending invitations to the user's address into memberships.
// An existing membership keeps its role.
async function acceptInvites(db, user) {
  await db.query(
    "INSERT INTO energy_hour.workspace_member(workspace_id,user_id,role) " +
    "SELECT workspace_id, $1, role FROM energy_hour.workspace_invite WHERE email=$2 ON CONFLICT DO NOTHING",
    [user.id, normalizeEmail(user.email)]
  );
  await db.query("DELETE FROM energy_hour.workspace_invite WHERE email=$1", [normalizeEmail(user.email)]);
}

// The workspaces the user can open, with their role and how many artist
// places are used. A superadmin sees every workspace.
async function userWorkspaces(user, workspaceId = null) {
  const { rows } = await getPool().query(`
    SELECT w.id, w.name, w.artist_limit, m.role AS member_role,
      (SELECT count(*)::int FROM energy_hour.artist a WHERE a.workspace_id=w.id) AS artist_count
    FROM energy_hour.workspace w
    LEFT JOIN energy_hour.workspace_member m ON m.workspace_id=w.id AND m.user_id=$1
    WHERE ($2::boolean OR m.user_id IS NOT NULL) AND ($3::uuid IS NULL OR w.id=$3)
    ORDER BY lower(w.name), w.id`, [user.id, user.role === "superadmin", workspaceId]);
  return rows.map(({ member_role: memberRole, ...workspace }) => ({
    ...workspace,
    role: effectiveRole(user, memberRole),
    superadmin: !memberRole && user.role === "superadmin",
    slots_left: artistSlotsLeft(workspace.artist_limit, workspace.artist_count)
  }));
}

async function findWorkspace(user, workspaceId) {
  if (!UUID_PATTERN.test(workspaceId)) return null;
  const [workspace] = await userWorkspaces(user, workspaceId);
  return workspace || null;
}

async function listWorkspaces(user) {
  // An invitation to an account that already exists is accepted the next
  // time it opens the admin.
  await acceptInvites(getPool(), user);
  return json(200, { workspaces: await userWorkspaces(user) });
}

async function listMembers(workspace) {
  if (workspace.role !== "owner") return json(403, { error: "Bara ägare kan se medlemmarna." });
  const pool = getPool();
  const [{ rows: members }, { rows: invites }] = await Promise.all([
    pool.query(
      "SELECT u.id, u.email, m.role FROM energy_hour.workspace_member m JOIN energy_hour.admin_user u ON u.id=m.user_id " +
      "WHERE m.workspace_id=$1 ORDER BY (m.role='owner') DESC, lower(u.email)", [workspace.id]),
    pool.query(
      "SELECT i.id, i.email, i.role, i.sent_at, u.email AS invited_by FROM energy_hour.workspace_invite i " +
      "LEFT JOIN energy_hour.admin_user u ON u.id=i.invited_by WHERE i.workspace_id=$1 ORDER BY i.created_at DESC", [workspace.id])
  ]);
  return json(200, { members, invites });
}

async function createInvite(event, workspace, user) {
  if (workspace.role !== "owner") return json(403, { error: "Bara ägare kan bjuda in medlemmar." });
  const bytes = decodeBody(event);
  if (bytes.length > MAX_BODY_BYTES) return json(413, { error: "Request too large." });
  let input;
  try { input = JSON.parse(bytes.toString("utf8")); } catch { return json(400, { error: "Invalid JSON." }); }
  let invite;
  try { invite = validateInvite(input); } catch (error) { return json(400, { error: error.message }); }

  const { rowCount: member } = await getPool().query(
    "SELECT 1 FROM energy_hour.workspace_member m JOIN energy_hour.admin_user u ON u.id=m.user_id " +
    "WHERE m.workspace_id=$1 AND u.email=$2", [workspace.id, invite.email]
  );
  if (member) return json(409, { error: `${invite.email} är redan medlem i ${workspace.name}.` });
  const id = randomUUID();
  const { rowCount } = await getPool().query(
    "INSERT INTO energy_hour.workspace_invite(id,workspace_id,email,role,invited_by) VALUES($1,$2,$3,$4,$5) " +
    "ON CONFLICT (workspace_id, email) DO NOTHING",
    [id, workspace.id, invite.email, invite.role, user.id]
  );
  if (!rowCount) return json(409, { error: `${invite.email} har redan en väntande inbjudan. Använd Skicka igen.` });
  await getPool().query(
    "INSERT INTO energy_hour.admin_audit(id,action,login_email_hash) VALUES($1,'invite-member',$2)",
    [randomUUID(), createHash("sha256").update(invite.email).digest("hex")]
  );
  await sendInviteEmail(invite.email, workspace.name, invite.role, user.email);
  return json(201, { invite: { id, ...invite } });
}

async function resendInvite(workspace, inviteId, user) {
  if (workspace.role !== "owner") return json(403, { error: "Bara ägare kan skicka inbjudningar." });
  if (!UUID_PATTERN.test(inviteId)) return json(404, { error: "Inbjudan finns inte." });
  const { rows: [invite] } = await getPool().query(
    "SELECT email, role, sent_at FROM energy_hour.workspace_invite WHERE id=$1 AND workspace_id=$2", [inviteId, workspace.id]
  );
  if (!invite) return json(404, { error: "Inbjudan finns inte längre." });
  const wait = inviteResendWait(invite.sent_at);
  if (wait) return json(429, { error: `Inbjudan skickades nyss. Försök igen om ${wait} sekunder.` }, { "Retry-After": String(wait) });
  // The same wait in the update itself, so two clicks send one email.
  const { rows: [updated] } = await getPool().query(
    "UPDATE energy_hour.workspace_invite SET sent_at=now() " +
    "WHERE id=$1 AND sent_at <= now() - make_interval(secs => $2) RETURNING sent_at",
    [inviteId, INVITE_RESEND_SECONDS]
  );
  if (!updated) return json(429, { error: "Inbjudan skickades nyss." });
  await sendInviteEmail(invite.email, workspace.name, invite.role, user.email);
  return json(200, { ok: true, sent_at: updated.sent_at });
}

function artistSiteUrl(artist) {
  const value = artist.slug === LEGACY_ARTIST
    ? process.env.ADMIN_SITE_BASE_URL || artist.site_url
    : artist.site_url;
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) ? url.origin + url.pathname.replace(/\/+$/, "") : null;
}

// The artists the user can work on: those in workspaces where they are a
// member (any role), or every artist for a superadmin. Optionally one
// artist, or one workspace's artists.
async function accessibleArtists(user, { artistId = null, workspaceId = null } = {}) {
  const { rows } = await getPool().query(
    "SELECT a.id, a.slug, a.name, a.subdomain, a.site_url, a.workspace_id FROM energy_hour.artist a " +
    "WHERE ($1::uuid IS NULL OR a.id=$1) AND ($4::uuid IS NULL OR a.workspace_id=$4) AND ($2::boolean OR EXISTS (" +
    "SELECT 1 FROM energy_hour.workspace_member m WHERE m.user_id=$3 AND m.workspace_id=a.workspace_id)) " +
    "ORDER BY a.name, a.id",
    [artistId, user.role === "superadmin", user.id, workspaceId]
  );
  return rows;
}

// The workspace an artist belongs to, as the user sees it (with their
// role), or null when the user cannot open the artist.
async function artistWorkspace(user, artistId) {
  if (!UUID_PATTERN.test(artistId)) return null;
  const [artist] = await accessibleArtists(user, { artistId });
  return artist ? findWorkspace(user, artist.workspace_id) : null;
}

// Each artist with what the admin's artist list shows: its tracks, the
// newest published covers, and whether it is on trakks.org yet.
async function listArtists(user, workspace) {
  const artists = await accessibleArtists(user, { workspaceId: workspace.id });
  const { rows: stats } = await getPool().query(`
    SELECT a.id, a.build_enabled,
      (SELECT count(*)::int FROM energy_hour.track t WHERE t.artist_id=a.id) AS track_count,
      (SELECT count(*)::int FROM energy_hour.track t WHERE t.artist_id=a.id AND t.submitted_at IS NOT NULL) AS published_count,
      (SELECT max(t.submitted_at) FROM energy_hour.track t WHERE t.artist_id=a.id) AS latest_published_at,
      coalesce((SELECT array_agg(k) FROM (
        SELECT coalesce(t.thumbnail_object_key, t.cover_object_key) AS k FROM energy_hour.track t
        WHERE t.artist_id=a.id AND t.submitted_at IS NOT NULL AND coalesce(t.thumbnail_object_key, t.cover_object_key) IS NOT NULL
          AND coalesce(t.thumbnail_object_key, t.cover_object_key) NOT LIKE 'uploads/%'
        ORDER BY t.submitted_at DESC LIMIT 3) newest), '{}') AS covers
    FROM energy_hour.artist a WHERE a.id = ANY($1::uuid[])`, [artists.map((artist) => artist.id)]);
  const byId = new Map(stats.map((row) => [row.id, row]));
  const trakksOrigin = (process.env.ADMIN_TRAKKS_ORIGIN || "https://trakks.org").replace(/\/+$/, "");
  const listed = await Promise.all(artists.map(async (artist) => {
    const { id, ...stat } = byId.get(artist.id) || {};
    const trakksUrl = `${trakksOrigin}/${artist.slug}/`;
    const marker = stat.build_enabled ? await readPublicationMarker(trakksUrl) : null;
    return {
      ...artist, ...stat,
      site_url: artistSiteUrl(artist),
      trakks_url: trakksUrl,
      publication: artistPublication(stat.build_enabled, marker)
    };
  }));
  return json(200, { workspace, artists: listed });
}

// The audit actions that the jobs view shows as the pipeline's history.
const JOB_ACTIONS = [
  "validate-upload", "validate-upload-failed", "submit-track",
  "process-track", "process-track-failed", "publish-track", "publish-track-failed", "publish-artist"
];

// What the upload and media pipeline is doing for the artists the user can
// see: published tracks waiting for media-job or the playlist, what failed
// and why, and the last week's job events. An artist on its way to
// trakks.org comes from /api/artists, which already reads the marker.
async function listJobs(user, workspace) {
  const artistIds = (await accessibleArtists(user, { workspaceId: workspace.id })).map((artist) => artist.id);
  const pool = getPool();
  const [{ rows: active }, { rows: failures }, { rows: events }] = await Promise.all([
    pool.query(`
      SELECT t.id AS track_id, t.title, t.status, t.updated_at, t.published_at, a.id AS artist_id, a.name AS artist_name,
        coalesce((SELECT array_agg(DISTINCT u.kind) FROM energy_hour.track_upload u
          WHERE u.track_id=t.id AND u.state='validated'), '{}') AS pending_kinds
      FROM energy_hour.track t JOIN energy_hour.artist a ON a.id=t.artist_id
      WHERE t.artist_id = ANY($1::uuid[]) AND t.submitted_at IS NOT NULL AND t.status IN ('uploaded','validated','ready')
      ORDER BY t.updated_at`, [artistIds]),
    // A failed track is an open problem until it is fixed. A failed upload
    // on a track that did not fail (a published track keeps its live media)
    // is listed for two weeks.
    pool.query(`
      SELECT * FROM (
        SELECT 'track' AS source, t.id AS track_id, t.title, a.id AS artist_id, a.name AS artist_name, t.published_at,
          NULL AS kind, NULL AS original_name, t.updated_at AS at,
          coalesce(t.failure_reason, (SELECT u.failure_reason FROM energy_hour.track_upload u
            WHERE u.track_id=t.id AND u.state='failed' ORDER BY u.updated_at DESC LIMIT 1)) AS reason
        FROM energy_hour.track t JOIN energy_hour.artist a ON a.id=t.artist_id
        WHERE t.artist_id = ANY($1::uuid[]) AND t.status='failed'
        UNION ALL
        SELECT 'upload', t.id, t.title, a.id, a.name, t.published_at, u.kind, u.original_name, u.updated_at, u.failure_reason
        FROM energy_hour.track_upload u JOIN energy_hour.track t ON t.id=u.track_id JOIN energy_hour.artist a ON a.id=t.artist_id
        WHERE t.artist_id = ANY($1::uuid[]) AND t.status <> 'failed' AND u.state='failed'
          AND u.updated_at > now() - interval '14 days'
      ) failure ORDER BY at DESC LIMIT 50`, [artistIds]),
    pool.query(`
      SELECT e.action, e.created_at AS at, t.id AS track_id, t.title, a.id AS artist_id, a.name AS artist_name
      FROM energy_hour.admin_audit e
      LEFT JOIN energy_hour.track t ON t.id=e.track_id
      JOIN energy_hour.artist a ON a.id = coalesce(t.artist_id, e.artist_id)
      WHERE a.id = ANY($1::uuid[]) AND e.action = ANY($2::text[]) AND e.created_at > now() - interval '7 days'
      ORDER BY e.created_at DESC LIMIT 300`, [artistIds, JOB_ACTIONS])
  ]);
  return json(200, { active, failures, events, checked_at: new Date().toISOString() });
}

async function readPublicationMarker(trakksUrl) {
  try {
    const response = await fetch(new URL("content-version.txt", trakksUrl), {
      signal: AbortSignal.timeout(3000), redirect: "error"
    });
    return { ok: response.ok, status: response.status, text: response.ok ? await response.text() : "" };
  } catch (error) {
    return { error: error.message };
  }
}

// Deletes an artist from the admin. Only one that has never been put on
// trakks.org and has no tracks left, so nothing published or uploaded is
// orphaned: tracks are deleted one by one first, with their media.
async function deleteArtist(artistId, user) {
  if (user.role !== "superadmin") return json(403, { error: "Bara superadmin kan ta bort artister." });
  if (!UUID_PATTERN.test(artistId)) return json(404, { error: "Artisten finns inte." });
  const { rows: [artist] } = await getPool().query(
    "SELECT a.slug, a.name, a.build_enabled, (SELECT count(*)::int FROM energy_hour.track t WHERE t.artist_id=a.id) AS track_count " +
    "FROM energy_hour.artist a WHERE a.id=$1", [artistId]
  );
  if (!artist) return json(404, { error: "Artisten finns inte." });
  const refusal = artistDeletionRefusal(artist);
  if (refusal) return json(409, { error: refusal });
  try {
    const { rowCount } = await getPool().query(
      "DELETE FROM energy_hour.artist a WHERE a.id=$1 AND NOT a.build_enabled " +
      "AND NOT EXISTS (SELECT 1 FROM energy_hour.track t WHERE t.artist_id=a.id)", [artistId]
    );
    if (!rowCount) return json(409, { error: "Artisten ändrades medan den togs bort. Försök igen." });
  } catch (error) {
    if (error.code === "23503") return json(409, { error: "Ta bort artistens låtar först." });
    throw error;
  }
  await getPool().query(
    "INSERT INTO energy_hour.admin_audit(id,action,artist_id) VALUES($1,'delete-artist',$2)",
    [randomUUID(), artistId]
  );
  return json(200, { ok: true });
}

// Turns on an artist's site build, which puts the artist on trakks.org
// within a deploy run (see list-build-targets.js). Only once the artist
// has a published track, so the page is never built empty.
async function publishArtist(artistId, user) {
  const workspace = await artistWorkspace(user, artistId);
  if (!workspace) return json(404, { error: "Artisten finns inte." });
  if (workspace.role !== "owner") return json(403, { error: "Bara ägare kan publicera artister." });
  const { rows: [artist] } = await getPool().query(
    "SELECT a.id, a.build_enabled, (SELECT count(*)::int FROM energy_hour.track t " +
    "WHERE t.artist_id=a.id AND t.submitted_at IS NOT NULL) AS published_count FROM energy_hour.artist a WHERE a.id=$1",
    [artistId]
  );
  if (!artist) return json(404, { error: "Artisten finns inte." });
  if (!artist.published_count) return json(409, { error: "Publicera minst en låt innan artisten publiceras." });
  if (!artist.build_enabled) {
    await getPool().query("UPDATE energy_hour.artist SET build_enabled=true WHERE id=$1", [artistId]);
    buildSignal.artists();
    await getPool().query(
      "INSERT INTO energy_hour.admin_audit(id,action,artist_id) VALUES($1,'publish-artist',$2)",
      [randomUUID(), artistId]
    );
  }
  return json(200, { ok: true });
}

const ARTIST_PROFILE_COLUMNS = "id, name, slug, subdomain, tagline, bio, links, accent_color, build_enabled";

// An owner of the artist's workspace (or a superadmin) registers artists
// within the workspace's limit and edits their profiles.
async function manageArtist(event, method, artistId, user, createIn = null) {
  const workspace = createIn || await artistWorkspace(user, artistId);
  if (!workspace) return json(404, { error: "Artisten finns inte." });
  if (workspace.role !== "owner") return json(403, { error: "Bara ägare kan hantera artister." });

  if (method === "GET") {
    const { rows: [artist] } = await getPool().query(
      "SELECT " + ARTIST_PROFILE_COLUMNS + " FROM energy_hour.artist WHERE id=$1", [artistId]
    );
    return artist ? json(200, { artist }) : json(404, { error: "Artisten finns inte." });
  }

  const bytes = decodeBody(event);
  if (bytes.length > MAX_BODY_BYTES) return json(413, { error: "Request too large." });
  let input;
  try { input = JSON.parse(bytes.toString("utf8")); } catch { return json(400, { error: "Invalid JSON." }); }
  let profile;
  try { profile = validateArtistProfile(input); } catch (error) { return json(400, { error: error.message }); }

  const fields = [profile.name, profile.subdomain, profile.tagline, profile.bio, profile.links, profile.accent_color];
  try {
    if (method === "POST") return await createArtist(workspace, profile, fields);
    const { rows: [artist] } = await getPool().query(
      "UPDATE energy_hour.artist SET name=$3, subdomain=$4, tagline=$5, bio=$6, links=$7, accent_color=$8, build_enabled=COALESCE($9, build_enabled) " +
      "WHERE id=$1 AND slug=$2 RETURNING " + ARTIST_PROFILE_COLUMNS, [artistId, profile.slug, ...fields, profile.build_enabled ?? null]
    );
    if (artist) {
      // Left out of the request, build_enabled stays as it is.
      if (profile.build_enabled != null) buildSignal.artists();
      else if (artist.build_enabled) buildSignal.content();
      return json(200, { artist });
    }
    const { rowCount } = await getPool().query("SELECT 1 FROM energy_hour.artist WHERE id=$1", [artistId]);
    return rowCount
      ? json(409, { error: "Sluggen kan inte ändras efter att artisten har skapats." })
      : json(404, { error: "Artisten finns inte." });
  } catch (error) {
    if (error.code === "23505") {
      // The unique constraints from migrations 007 and 010.
      if (error.constraint === "artist_subdomain_key") return json(409, { error: "Subdomänen används redan av en annan artist." });
      if (error.constraint === "artist_slug_key") return json(409, { error: "Sluggen används redan av en annan artist." });
      return json(409, { error: "Sluggen eller subdomänen används redan." });
    }
    throw error;
  }
}

// Counts and inserts under one lock per workspace, so two owners cannot
// both take the last place. Every saved artist counts, published or not.
async function createArtist(workspace, profile, fields) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(133, hashtext($1))", [workspace.id]);
    const { rows: [{ count, artist_limit: limit }] } = await client.query(
      "SELECT w.artist_limit, (SELECT count(*)::int FROM energy_hour.artist a WHERE a.workspace_id=w.id) AS count " +
      "FROM energy_hour.workspace w WHERE w.id=$1", [workspace.id]
    );
    if (!artistSlotsLeft(limit, count)) {
      await client.query("ROLLBACK");
      return json(409, { error: `Alla ${limit} artistplatser i ${workspace.name} används.` });
    }
    const { rows: [artist] } = await client.query(
      "INSERT INTO energy_hour.artist(id,slug,name,subdomain,tagline,bio,links,accent_color,build_enabled,workspace_id) " +
      "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING " + ARTIST_PROFILE_COLUMNS,
      [randomUUID(), profile.slug, ...fields, profile.build_enabled ?? false, workspace.id]
    );
    await client.query("COMMIT");
    if (artist.build_enabled) buildSignal.artists();
    return json(201, { artist });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// Long enough for an editing session; the list is reloaded far more often.
const COVER_PREVIEW_SECONDS = 60 * 60;
const previewUrl = (key) => getSignedUrl(getS3(), new GetObjectCommand({
  Bucket: required("ADMIN_UPLOAD_BUCKET"),
  Key: key
}), { expiresIn: COVER_PREVIEW_SECONDS }).catch(() => null);

// A picture for the song's scene as the admin shows it: from the media CDN
// once media-job has rendered it, until then the upload itself.
async function imageForAdmin({ id, state, focus_x: x, focus_y: y, variants, upload_key: uploadKey, failure_reason: reason }) {
  const mediaBase = (process.env.ADMIN_MEDIA_PUBLIC_BASE_URL || "https://media.trakks.org").replace(/\/$/, "");
  return { id, state, x, y, reason, url: variants?.length ? `${mediaBase}/${variants[0].key}` : await previewUrl(uploadKey) };
}

async function listTracks(artist) {
  const { rows } = await getPool().query(`
    SELECT t.*, a.slug AS artist_slug,
      coalesce((SELECT json_object_agg(platform,url) FROM energy_hour.track_link l WHERE l.track_id=t.id),'{}'::json) AS links,
      r.release_type,r.release_date,r.label,r.isrc,r.barcode,
      (SELECT json_build_object('id',o.id,'title',o.title,'artist',oa.name)
       FROM energy_hour.track o JOIN energy_hour.artist oa ON oa.id=o.artist_id
       WHERE o.id=t.remix_of_id) AS remix_of,
      (SELECT u.audio_processing FROM energy_hour.track_upload u
       WHERE u.track_id=t.id AND u.kind='audio' AND u.state='processed'
       ORDER BY u.updated_at DESC, u.created_at DESC, u.id DESC LIMIT 1) AS audio_processing
    FROM energy_hour.track t
    JOIN energy_hour.artist a ON a.id=t.artist_id
    LEFT JOIN energy_hour.track_release r ON r.track_id=t.id
    WHERE t.artist_id=$1
    ORDER BY t.created_at DESC`, [artist.id]);
  // Each track's position in the published playlist.json, so the admin
  // lists tracks in the same order as the app. Best effort: the list still
  // works (in creation order) if the playlist cannot be read.
  const bucket = required("ADMIN_MEDIA_BUCKET");
  const playlist = await fetchCurrentPlaylist(bucket, playlistKey(artist.slug)).catch(() => null);
  const positions = new Map((playlist || []).map((entry, index) => [entry.id, index]));
  // Whether the app shows the lyrics in time with the music: what is
  // published, which can differ from what is approved in the database. Null
  // when the playlist cannot be read.
  const synced = new Set((playlist || []).filter((entry) => entry.lyrics && entry.lyricTimes?.length).map(({ id }) => id));
  for (const row of rows) {
    row.playlist_position = positions.get(row.id) ?? null;
    row.lyrics_synced = playlist && synced.has(row.id);
  }
  // A cover media-job has not processed yet lives in the private upload
  // bucket; a short-lived presigned URL lets the admin show it anyway.
  await Promise.all(rows.map(async (row) => {
    const key = coverPreviewKey(row);
    if (!key) return;
    row.cover_preview_url = await previewUrl(key);
  }));
  // Null without the table: the admin then leaves the pictures out.
  const images = await queryTrackImages(getPool(),
    `SELECT i.* FROM energy_hour.track_image i JOIN energy_hour.track t ON t.id=i.track_id
     WHERE t.artist_id=$1 AND i.state <> 'requested' ORDER BY i.position, i.created_at, i.id`, [artist.id]);
  const imagesOf = Map.groupBy(images || [], (image) => image.track_id);
  await Promise.all(rows.map(async (row) => {
    row.images = images && await Promise.all((imagesOf.get(row.id) || []).map(imageForAdmin));
  }));
  return json(200, { tracks: rows });
}

// The body is intentionally ignored: a track starts as nothing but a
// server-generated id, so the admin UI can begin uploading audio the
// instant a file is picked, before any metadata exists. Title and
// everything else is filled in afterwards via PATCH /api/tracks/:id - see
// docs/TRACK_UPLOAD_PLAN.md, "Uploadflödet".
async function createTrack(artist) {
  const id = randomUUID();
  await getPool().query("INSERT INTO energy_hour.track(id,status,artist_id) VALUES ($1,'draft',$2)", [id, artist.id]);
  await getPool().query(
    "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'create-track',$2)",
    [randomUUID(), id]
  );
  return json(201, { track: { id, artist_id: artist.id, status: "draft" } });
}

// The tracks that a remix or version can be linked to: published ones, by an
// artist on trakks.org or one the user can open ($2). Not the track itself
// ($1), nor a track that is, directly or through others, a remix of it. A
// remix cannot be linked to its own versions either, but two versions can
// point at each other: they are equals, and the user may start from either.
const ORIGINALS_SQL = `
  WITH RECURSIVE remixes(id) AS (
    SELECT $1::text
    UNION
    SELECT t.id FROM energy_hour.track t JOIN remixes ON t.remix_of_id=remixes.id
    LEFT JOIN energy_hour.track_release r ON r.track_id=t.id
    WHERE r.release_type='Remix'
      OR EXISTS (SELECT FROM energy_hour.track_release WHERE track_id=$1 AND release_type='Remix')
  )
  SELECT t.id, t.title, a.name AS artist
  FROM energy_hour.track t JOIN energy_hour.artist a ON a.id=t.artist_id
  WHERE t.submitted_at IS NOT NULL AND t.title IS NOT NULL
    AND (a.build_enabled OR a.id = ANY($2::uuid[]))
    AND t.id NOT IN (SELECT id FROM remixes)`;

// Suggestions while the user types in the admin's "Original" or "Version av"
// field, the track's own artist first.
async function searchOriginals(event, trackId, artist, user) {
  const patterns = searchPatterns(event.queryStringParameters?.q);
  if (!patterns.length) return json(200, { tracks: [] });
  const artistIds = (await accessibleArtists(user)).map(({ id }) => id);
  const { rows } = await getPool().query(
    `${ORIGINALS_SQL} AND concat_ws(' ', t.title, a.name) ILIKE ALL($3::text[])
     ORDER BY (a.id=$4::uuid) DESC, t.title, a.name, t.id LIMIT 8`,
    [trackId, artistIds, patterns, artist.id]
  );
  return json(200, { tracks: rows });
}

async function updateTrack(event, trackId, user) {
  const bytes = decodeBody(event);
  if (bytes.length > MAX_BODY_BYTES) return json(413, { error: "Request too large." });
  let input;
  try { input = JSON.parse(bytes.toString("utf8")); } catch { return json(400, { error: "Invalid JSON." }); }
  let patch;
  try { patch = validateTrackUpdate(input); } catch (error) { return json(400, { error: error.message }); }

  const originalArtistIds = patch.remixOf ? (await accessibleArtists(user)).map(({ id }) => id) : [];
  const client = await getPool().connect();
  let submittedAt;
  let timesWereApproved = false;
  let unfeaturedPublished = [];
  // A derived slug (the admin UI never sends an explicit one - see
  // validateTrackUpdate) can collide with another track that happens to
  // share a title, or a filename-derived one repeated for a different song
  // entirely - nothing unusual about that from the user's point of view,
  // and not worth a technical "slug already exists" error. So a collision
  // on a derived slug is resolved automatically here by appending "-2",
  // "-3", ... until a free one is found, rather than surfaced to the user
  // at all. An explicit slug (API callers only; no such field in the admin
  // UI) still fails loudly - silently renaming something the caller asked
  // for by name could be surprising.
  const baseSlug = patch.slug;
  const slugAutoDedupe = patch.slug !== undefined && !patch.slugExplicit;
  const maxSlugAttempts = slugAutoDedupe ? 50 : 1;
  try {
    for (let attempt = 1; attempt <= maxSlugAttempts; attempt++) {
      try {
        await client.query("BEGIN");
        const { rows } = await client.query("SELECT submitted_at, artist_id, lyric_times FROM energy_hour.track WHERE id=$1 FOR UPDATE", [trackId]);
        if (!rows.length) { await client.query("ROLLBACK"); return json(404, { error: "Track not found." }); }
        submittedAt = rows[0].submitted_at;
        timesWereApproved = rows[0].lyric_times?.approved === true;
        // The slug is part of the track's public URL and the lyrics file's key
        // (lyrics/<slug>.txt), so once the track is live a new title keeps
        // the slug it was published with: a bookmarked or shared link still
        // works. The admin asks before it unlocks a published title.
        if (patch.title !== undefined && submittedAt) {
          if (patch.slugExplicit) {
            await client.query("ROLLBACK");
            return json(409, { error: "Adressen kan inte ändras efter publicering." });
          }
          delete patch.slug;
        }

        // Only one track is featured (the app opens on it, and the site
        // build puts it at the top of the home page): featuring this one
        // un-features the others, whose published entries are refreshed
        // after the commit below.
        if (patch.featured === true) {
          const { rows: unfeatured } = await client.query(
            "UPDATE energy_hour.track SET featured=false, updated_at=now() WHERE featured AND id<>$1 AND artist_id=$2 RETURNING id, submitted_at",
            [trackId, rows[0].artist_id]
          );
          unfeaturedPublished = unfeatured.filter((row) => row.submitted_at).map((row) => row.id);
        }
        const columns = ["title", "slug", "teaser", "story", "lyrics", "credits", "featured"];
        const sets = columns.filter((column) => patch[column] !== undefined);
        if (sets.length) {
          const assignments = sets.map((column, index) => `${column}=$${index + 2}`).join(",");
          await client.query(`UPDATE energy_hour.track SET ${assignments}, updated_at=now() WHERE id=$1`, [trackId, ...sets.map((column) => patch[column])]);
        }
        if (patch.lyricTimes !== undefined) {
          if (patch.lyricTimes?.approved) {
            const { rows: [{ lyrics }] } = await client.query("SELECT lyrics FROM energy_hour.track WHERE id=$1", [trackId]);
            if (!timesMatchLyrics(patch.lyricTimes, lyrics)) {
              await client.query("ROLLBACK");
              return json(409, { error: "Sångtexten har ändrats. Öppna texttiderna igen innan du godkänner dem." });
            }
          }
          await client.query(
            "UPDATE energy_hour.track SET lyric_times=$2::jsonb, updated_at=now() WHERE id=$1",
            [trackId, patch.lyricTimes && JSON.stringify(patch.lyricTimes)]
          );
        } else if (patch.lyrics !== undefined) {
          // Approved times were approved for the lyrics as they were.
          const { rows: [{ lyric_times: times }] } = await client.query(
            "SELECT lyric_times FROM energy_hour.track WHERE id=$1", [trackId]
          );
          if (times?.approved && !timesMatchLyrics(times, patch.lyrics)) {
            await client.query(
              "UPDATE energy_hour.track SET lyric_times=jsonb_set(lyric_times,'{approved}','false') WHERE id=$1", [trackId]
            );
          }
        }
        const releaseType = async () => (await client.query(
          "SELECT release_type FROM energy_hour.track_release WHERE track_id=$1", [trackId]
        )).rows[0]?.release_type || "";
        // The link means something else, or nothing, for another type, so a
        // new type starts without one.
        const typeChanged = patch.release !== undefined && patch.release.type !== await releaseType();
        if (patch.release) {
          await client.query(
            `INSERT INTO energy_hour.track_release(track_id,release_type,release_date,label,isrc,barcode)
             VALUES ($1,$2,$3,$4,$5,$6)
             ON CONFLICT(track_id) DO UPDATE SET release_type=EXCLUDED.release_type,release_date=EXCLUDED.release_date,label=EXCLUDED.label,isrc=EXCLUDED.isrc,barcode=EXCLUDED.barcode`,
            [trackId, patch.release.type || null, patch.release.date || null, patch.release.label || null, patch.release.isrc || null, patch.release.barcode || null]
          );
        }
        if (patch.remixOf) {
          if (!LINKED_TYPES.includes(await releaseType())) {
            await client.query("ROLLBACK");
            return json(409, { error: "Bara en remix eller version kan kopplas till en låt." });
          }
          const { rowCount: allowed } = await client.query(
            `${ORIGINALS_SQL} AND t.id=$3`, [trackId, originalArtistIds, patch.remixOf]
          );
          if (!allowed) {
            await client.query("ROLLBACK");
            return json(409, { error: "Låten kan inte kopplas till den här." });
          }
        }
        const remixOf = patch.remixOf === undefined && typeChanged ? null : patch.remixOf;
        if (remixOf !== undefined) {
          await client.query("UPDATE energy_hour.track SET remix_of_id=$2, updated_at=now() WHERE id=$1", [trackId, remixOf]);
        }
        if (patch.links) {
          await client.query("DELETE FROM energy_hour.track_link WHERE track_id=$1", [trackId]);
          // Already validated (https, known platform) by validateTrackUpdate.
          for (const [platform, url] of Object.entries(patch.links)) {
            await client.query("INSERT INTO energy_hour.track_link(track_id,platform,url) VALUES($1,$2,$3)", [trackId, platform, url]);
          }
        }
        await client.query(
          "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'update-track',$2)",
          [randomUUID(), trackId]
        );
        await client.query("COMMIT");
        break;
      } catch (error) {
        await client.query("ROLLBACK");
        if (String(error?.code) === "23505" && slugAutoDedupe && attempt < maxSlugAttempts) {
          patch.slug = `${baseSlug}-${attempt + 1}`;
          continue;
        }
        if (String(error?.code) === "23505") return json(409, { error: "Slug finns redan." });
        throw error;
      }
    }
  } finally {
    client.release();
  }

  // Once live, re-publish on every edit so a story/teaser/lyrics/credits fix
  // shows up immediately instead of waiting for media-job's next pass
  // (which only ever looks at tracks it hasn't published yet - see
  // publishReadyTracks in media-job/src/handler.js).
  // Of the lyrics' times only approved ones are in the published entry, so
  // each change while they are being corrected does not publish the track.
  const published = timesWereApproved || patch.lyricTimes?.approved ||
    Object.keys(patch).some((key) => key !== "lyricTimes");
  if (submittedAt && published) await publishTrackEntry(trackId);
  for (const id of unfeaturedPublished) await publishTrackEntry(id);

  const { rows } = await getPool().query(
    "SELECT id,title,slug,teaser,story,lyrics,lyric_times,credits,featured,status,submitted_at FROM energy_hour.track WHERE id=$1",
    [trackId]
  );
  return json(200, { track: rows[0] });
}

async function deleteTrack(trackId) {
  const { rows: trackRows } = await getPool().query(`
    SELECT t.*, a.slug AS artist_slug
    FROM energy_hour.track t JOIN energy_hour.artist a ON a.id=t.artist_id
    WHERE t.id=$1
  `, [trackId]);
  if (!trackRows.length) return json(404, { error: "Track not found." });
  const track = trackRows[0];

  const { rows: uploadRows } = await getPool().query("SELECT object_key FROM energy_hour.track_upload WHERE track_id=$1", [trackId]);
  const imageRows = await queryTrackImages(getPool(), "SELECT upload_key, variants FROM energy_hour.track_image WHERE track_id=$1", [trackId]) || [];
  uploadRows.push(...imageRows.map((row) => ({ object_key: row.upload_key })));

  let lyricsKey;
  if (track.submitted_at) {
    const bucket = required("ADMIN_MEDIA_BUCKET");
    const lockClient = await getPool().connect();
    try {
      await playlistLock(lockClient, track, true);
      const key = playlistKey(track.artist_slug);
      const tracks = await fetchCurrentPlaylist(bucket, key);
      const mediaBase = process.env.ADMIN_MEDIA_PUBLIC_BASE_URL || "https://media.trakks.org";
      const { rows: [current] } = await lockClient.query(
        "SELECT lyrics, lyrics_object_key FROM energy_hour.track WHERE id=$1 AND artist_id=$2", [trackId, track.artist_id]
      );
      if (!current) return json(404, { error: "Track not found." });
      const existingUrl = tracks.find((entry) => entry.id === trackId)?.lyrics;
      lyricsKey = lyricsLocation({ ...track, ...current }, existingUrl, mediaBase).key;
      const remaining = tracks.filter((entry) => entry.id !== trackId);
      if (lyricsKey && lyricsKey !== current.lyrics_object_key) {
        await lockClient.query("UPDATE energy_hour.track SET lyrics_object_key=$1 WHERE id=$2", [lyricsKey, trackId]);
      }
      await writePlaylist(track.artist_slug, remaining, (key, body) => putPlaylist(bucket, key, body));
      if (lyricsKey && remaining.some((entry) => URL.canParse(entry.lyrics) &&
          new URL(entry.lyrics).pathname === new URL(lyricsKey, mediaBase.replace(/\/$/, "") + "/").pathname)) {
        lyricsKey = undefined;
      }
      await lockClient.query("DELETE FROM energy_hour.track WHERE id=$1", [trackId]);
    } finally {
      await playlistLock(lockClient, track, false).catch(() => {});
      lockClient.release();
    }
  } else {
    await getPool().query("DELETE FROM energy_hour.track WHERE id=$1", [trackId]);
  }

  const cleanupErrors = [];

  if (uploadRows.length) {
    try {
      await getS3().send(new DeleteObjectsCommand({
        Bucket: required("ADMIN_UPLOAD_BUCKET"),
        Delete: { Objects: uploadRows.map((row) => ({ Key: row.object_key })) }
      }));
    } catch (error) {
      cleanupErrors.push(`upload: ${error.message}`);
    }
  }

  if (track.submitted_at) {
    const mediaKeys = [
      track.audio_object_key,
      track.cover_object_key,
      track.thumbnail_object_key,
      track.energy_object_key,
      lyricsKey,
      ...imageRows.flatMap(({ variants }) => (variants || []).map(({ key }) => key))
    ].filter((key, index, keys) => key && keys.indexOf(key) === index);
    if (mediaKeys.length) {
      try {
        await getS3().send(new DeleteObjectsCommand({
          Bucket: required("ADMIN_MEDIA_BUCKET"),
          Delete: { Objects: mediaKeys.map((Key) => ({ Key })) }
        }));
      } catch (error) {
        cleanupErrors.push(`media: ${error.message}`);
      }
    }
  }

  if (process.env.ADMIN_SITE_BUCKET && track.slug && track.artist_slug === LEGACY_ARTIST) {
    try {
      await getS3().send(new DeleteObjectsCommand({
        Bucket: process.env.ADMIN_SITE_BUCKET,
        Delete: { Objects: [{ Key: `tracks/${track.slug}/index.html` }] }
      }));
    } catch (error) {
      cleanupErrors.push(`site: ${error.message}`);
    }
  }

  await getPool().query(
    "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'delete-track',$2)",
    [randomUUID(), trackId]
  );
  return json(200, { ok: true, cleanupErrors });
}

async function putPlaylist(bucket, key, body) {
  await getS3().send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: body,
    ContentType: "application/json; charset=utf-8",
    CacheControl: "no-cache"
  }));
  buildSignal.content();
}

async function fetchCurrentPlaylist(bucket, key) {
  try {
    const object = await getS3().send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const bytes = await streamToBuffer(object.Body);
    const tracks = JSON.parse(bytes.toString("utf8"));
    if (!Array.isArray(tracks)) throw new Error(`Invalid playlist: ${key}`);
    return tracks;
  } catch (error) {
    if ((error.name === "NoSuchKey" || error.Code === "NoSuchKey") && key !== `${LEGACY_ARTIST}/playlist.json`) return [];
    throw error;
  }
}

// Writes (or refreshes) this track's entry in the public playlist.json,
// merged on top of whatever media-job has already published for it, so an
// edit made here never wipes out the real audio/cover/thumbnail/duration
// once processing has completed - it only ever touches the fields this
// function actually knows about. Before processing, that merge is a no-op
// (nothing published yet) and the result is deliberately a minimal entry
// with no audio/cover/thumbnail: those only exist once media-job has
// actually produced them (see docs/TRACK_UPLOAD_PLAN.md, "Publicering" and
// "Förhandsgranskning"). The app already treats a missing `audio` field as
// "still processing" (see src/app.js's usesAudio()).
async function publishTrackEntry(trackId) {
  const bucket = required("ADMIN_MEDIA_BUCKET");
  const { rows: [artist] } = await getPool().query(
    `SELECT t.artist_id, a.slug AS artist_slug
     FROM energy_hour.track t JOIN energy_hour.artist a ON a.id=t.artist_id WHERE t.id=$1`, [trackId]
  );
  if (!artist) throw new Error("Låten saknas.");
  const lockClient = await getPool().connect();
  let moved = false;
  try {
    await playlistLock(lockClient, artist, true);
    const { rows: [row] } = await lockClient.query(
      `SELECT t.*, a.slug AS artist_slug,
         coalesce((SELECT json_object_agg(platform,url) FROM energy_hour.track_link l WHERE l.track_id=t.id),'{}'::json) AS links,
         r.release_type,r.release_date,r.label,r.isrc,r.barcode
       FROM energy_hour.track t
       JOIN energy_hour.artist a ON a.id=t.artist_id
       LEFT JOIN energy_hour.track_release r ON r.track_id=t.id
       WHERE t.id=$1`,
      [trackId]
    );
    // Moved to another artist while this waited for the lock: publish it there.
    moved = Boolean(row) && row.artist_id !== artist.artist_id;
    if (moved) return;
    if (!row?.title || !row.slug) throw new Error("Låten saknar titel och kan inte publiceras.");
    const key = playlistKey(artist.artist_slug);
    const tracks = await fetchCurrentPlaylist(bucket, key);
    // First publication goes first; refreshing an existing ID preserves its position.
    const isNew = !tracks.some((entry) => entry.id === trackId);
    const byId = new Map((isNew ? [[trackId, {}]] : []).concat(tracks.map((entry) => [entry.id, entry])));
    const existing = byId.get(trackId) || {};
    const mediaBase = process.env.ADMIN_MEDIA_PUBLIC_BASE_URL || "https://media.trakks.org";
    const lyrics = lyricsLocation(row, existing.lyrics, mediaBase);
    if (row.lyrics) {
      await getS3().send(new PutObjectCommand({
        Bucket: bucket,
        Key: lyrics.key,
        Body: row.lyrics,
        ContentType: "text/plain; charset=utf-8",
        CacheControl: "no-cache"
      }));
    }
    if (lyrics.key && lyrics.key !== row.lyrics_object_key) {
      await lockClient.query("UPDATE energy_hour.track SET lyrics_object_key=$1 WHERE id=$2", [lyrics.key, trackId]);
    }
    byId.set(trackId, {
      ...existing,
      id: row.id,
      title: row.title,
      slug: row.slug,
      teaser: row.teaser || "",
      story: row.story || "",
      credits: row.credits || "",
      featured: row.featured === true,
      // Undefined drops an earlier link from the entry.
      remixOf: row.remix_of_id || undefined,
      lyrics: lyrics.url,
      lyricTimes: publishedLyricTimes(row),
      images: await publishedImages(lockClient, trackId, mediaBase),
      release: {
        type: row.release_type || undefined,
        date: row.release_date || undefined,
        label: row.label || undefined,
        isrc: row.isrc || undefined,
        barcode: row.barcode || undefined
      },
      // The database is the source of truth (the legacy tracks' links were
      // imported too), so a link removed in admin leaves the playlist.
      links: row.links || {}
    });
    await writePlaylist(artist.artist_slug, [...byId.values()], (key, body) => putPlaylist(bucket, key, body));
  } finally {
    await playlistLock(lockClient, artist, false).catch(() => {});
    lockClient.release();
    if (moved) await publishTrackEntry(trackId);
  }
}

const MOVE_BUSY = "Låten bearbetas just nu. Vänta tills den är klar och försök igen.";

// The artists the user may move this track to: those they own (a superadmin
// owns all), with the track's new address and what stands in the way.
async function listMoveTargets(trackId, source, user) {
  if ((await artistWorkspace(user, source.id))?.role !== "owner") {
    return json(403, { error: "Bara ägare kan flytta låtar." });
  }
  const owned = new Set((await userWorkspaces(user)).filter(({ role }) => role === "owner").map(({ id }) => id));
  const artists = (await accessibleArtists(user)).filter((artist) => artist.id !== source.id && owned.has(artist.workspace_id));
  const { rows } = await getPool().query(`
    SELECT a.id, a.build_enabled, t.slug, r.release_date,
      (SELECT o.title FROM energy_hour.track o WHERE o.artist_id=a.id AND o.slug=t.slug LIMIT 1) AS taken_by
    FROM energy_hour.artist a
    JOIN energy_hour.track t ON t.id=$1
    LEFT JOIN energy_hour.track_release r ON r.track_id=t.id
    WHERE a.id = ANY($2::uuid[])`, [trackId, artists.map(({ id }) => id)]);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const trakksOrigin = (process.env.ADMIN_TRAKKS_ORIGIN || "https://trakks.org").replace(/\/+$/, "");
  return json(200, {
    targets: artists.map((artist) => {
      const { build_enabled: built, slug, release_date: date, taken_by: takenBy } = byId.get(artist.id);
      const site = artistSiteUrl(artist) || `${trakksOrigin}/${artist.slug}`;
      return {
        id: artist.id, name: artist.name, url: `${site}/tracks/${slug}/`,
        built, dated: Boolean(date), taken_by: takenBy
      };
    })
  });
}

// Moves a published track to another artist. It keeps its id, and with it
// the listening statistics, and everything that hangs on the row: audio,
// cover, texts, release facts and links. Both playlists are locked, always
// in the same order. The new one is written first, so the track is never
// missing from both; anything that fails puts back what was written, and the
// database row only changes once both playlists are in place.
async function moveTrack(event, trackId, source, user) {
  let targetId;
  try { targetId = JSON.parse(decodeBody(event).toString("utf8")).artistId; } catch { return json(400, { error: "Invalid JSON." }); }
  if (typeof targetId !== "string" || !UUID_PATTERN.test(targetId) || targetId === source.id) {
    return json(400, { error: "Välj en annan artist." });
  }
  const [target] = await accessibleArtists(user, { artistId: targetId });
  if (!target) return json(404, { error: "Artisten finns inte." });
  for (const artist of [source, target]) {
    if ((await artistWorkspace(user, artist.id))?.role !== "owner") {
      return json(403, { error: "Du måste vara ägare för båda artisterna för att flytta låten." });
    }
  }

  const bucket = required("ADMIN_MEDIA_BUCKET");
  const mediaBase = (process.env.ADMIN_MEDIA_PUBLIC_BASE_URL || "https://media.trakks.org").replace(/\/$/, "");
  const write = (slug, tracks) => writePlaylist(slug, tracks, (key, body) => putPlaylist(bucket, key, body));
  const locks = [source, target].sort((a, b) => a.id.localeCompare(b.id))
    .map((artist) => ({ artist_id: artist.id, artist_slug: artist.slug }));
  const client = await getPool().connect();
  const undo = [];
  let trackLocked = false;
  try {
    for (const lock of locks) await playlistLock(client, lock, true);
    // media-job holds this lock while it works on the track.
    ({ rows: [{ locked: trackLocked }] } = await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [trackId]));
    if (!trackLocked) return json(409, { error: MOVE_BUSY });

    await client.query("BEGIN");
    const refuse = async (status, error) => {
      await client.query("ROLLBACK");
      return json(status, { error });
    };
    const { rows: [track] } = await client.query(
      "SELECT id, slug, status, submitted_at, lyrics, lyrics_object_key FROM energy_hour.track WHERE id=$1 AND artist_id=$2 FOR UPDATE",
      [trackId, source.id]
    );
    if (!track) return await refuse(404, "Track not found.");
    if (!track.submitted_at) return await refuse(409, "Publicera låten innan du flyttar den.");
    if (track.status === "failed") return await refuse(409, "Låtens senaste bearbetning misslyckades. Åtgärda det innan du flyttar den.");
    if (track.status !== "published") return await refuse(409, MOVE_BUSY);
    const { rowCount: taken } = await client.query(
      "SELECT 1 FROM energy_hour.track WHERE artist_id=$1 AND slug=$2", [target.id, track.slug]
    );
    if (taken) return await refuse(409, `${target.name} har redan en låt med adressen ${track.slug}.`);

    const from = await fetchCurrentPlaylist(bucket, playlistKey(source.slug));
    const to = await fetchCurrentPlaylist(bucket, playlistKey(target.slug));
    // Only in the new list: an earlier move was cut off before it was done.
    const published = from.find(({ id }) => id === trackId);
    const entry = published || to.find(({ id }) => id === trackId);
    if (!entry) return await refuse(409, `Låten finns inte i den publicerade listan för ${source.name}.`);

    // The lyrics file lives under its artist's prefix. The old file stays:
    // pages that are already open still point at it.
    const current = lyricsLocation({ ...track, artist_slug: source.slug }, published?.lyrics, mediaBase);
    const lyrics = track.lyrics || (current.key
      ? (await streamToBuffer((await getS3().send(new GetObjectCommand({ Bucket: bucket, Key: current.key }))).Body)).toString("utf8")
      : "");
    const lyricsKey = lyrics ? `${target.slug}/lyrics/${trackId}.txt` : null;
    if (lyricsKey) {
      await getS3().send(new PutObjectCommand({
        Bucket: bucket, Key: lyricsKey, Body: lyrics, ContentType: "text/plain; charset=utf-8", CacheControl: "no-cache"
      }));
    }

    const moved = { ...entry, featured: false, lyrics: lyricsKey ? `${mediaBase}/${lyricsKey}` : "" };
    await client.query(
      "UPDATE energy_hour.track SET artist_id=$2, featured=false, lyrics_object_key=$3, updated_at=now() WHERE id=$1",
      [trackId, target.id, lyricsKey]
    );
    await client.query("DELETE FROM energy_hour.track_move WHERE track_id=$1 AND artist_id=$2", [trackId, target.id]);
    await client.query(
      "INSERT INTO energy_hour.track_move(track_id,artist_id,slug) VALUES($1,$2,$3) " +
      "ON CONFLICT(track_id,artist_id) DO UPDATE SET slug=EXCLUDED.slug, moved_at=now()",
      [trackId, source.id, track.slug]
    );
    await client.query(
      "INSERT INTO energy_hour.admin_audit(id,action,track_id,artist_id) VALUES($1,'move-track',$2,$3)",
      [randomUUID(), trackId, source.id]
    );
    undo.push(() => write(target.slug, to));
    await write(target.slug, insertByReleaseDate(to.filter(({ id }) => id !== trackId), moved));
    undo.push(() => write(source.slug, from));
    await write(source.slug, from.filter(({ id }) => id !== trackId));
    await client.query("COMMIT");
    return json(200, { ok: true });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    for (const restore of undo.reverse()) {
      await restore().catch((undoError) => console.error(`Could not restore a playlist after moving ${trackId} failed`, undoError));
    }
    if (String(error?.code) === "23505") return json(409, { error: `${target.name} har redan en låt med samma adress.` });
    console.error(`Moving track ${trackId} failed`, error);
    return json(502, { error: "Flytten misslyckades. Låten ligger kvar hos artisten. Försök igen." });
  } finally {
    if (trackLocked) await client.query("SELECT pg_advisory_unlock(hashtext($1))", [trackId]).catch(() => {});
    for (const lock of locks.reverse()) await playlistLock(client, lock, false).catch(() => {});
    client.release();
  }
}

async function submitTrack(trackId, artist) {
  const { rows } = await getPool().query(
    "SELECT title, slug, audio_object_key, submitted_at FROM energy_hour.track WHERE id=$1",
    [trackId]
  );
  const track = rows[0];
  if (!track) return json(404, { error: "Track not found." });
  if (!track.title || !track.slug) return json(409, { error: "Låten saknar en titel." });
  if (!track.audio_object_key) return json(409, { error: "Ljudfilen är inte uppladdad och validerad än." });

  if (!track.submitted_at) {
    await getPool().query("UPDATE energy_hour.track SET submitted_at=now(), updated_at=now() WHERE id=$1", [trackId]);
    await getPool().query(
      "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'submit-track',$2)",
      [randomUUID(), trackId]
    );
  }
  // Idempotent by design (see docs/TRACK_UPLOAD_PLAN.md, "Publicering"): a
  // retry after a timeout just re-runs the same merge-and-write.
  await publishTrackEntry(trackId);

  const siteBaseUrl = artistSiteUrl(artist);
  // Not /tracks/<slug>/ - that URL is now a minimal, standalone content
  // page (see scripts/generate-site-files.js), not the interactive app, so
  // it would no longer actually open the player. /?track=<id> always does:
  // src/app.js's resolveInitialTrackIndex() matches it against the
  // freshly-fetched playlist.json regardless of whether this track's own
  // build-time page exists yet.
  return json(200, { ok: true, url: siteBaseUrl ? `${siteBaseUrl}/?track=${encodeURIComponent(trackId)}` : null });
}

async function uploadUrl(event, trackId) {
  const bytes = decodeBody(event);
  let input;
  try { input = JSON.parse(bytes.toString("utf8")); } catch { return json(400, { error: "Invalid JSON." }); }
  const kind = String(input.kind || "");
  const contentType = String(input.contentType || "");
  // thumbnail and lyrics are not user-facing uploads anymore: the thumbnail
  // is always derived from the cover by media-job, and lyrics are saved as
  // plain text via PATCH /api/tracks/:id (see validateTrackUpdate).
  if (!["audio","cover"].includes(kind)) return json(400, { error: "Invalid upload kind." });
  const limits = {
    audio: ["audio/wav","audio/aiff","audio/x-aiff","audio/mpeg","audio/mp4","audio/x-m4a"],
    cover: ["image/jpeg","image/png","image/webp"]
  };
  if (!limits[kind].includes(contentType)) return json(415, { error: "Unsupported content type." });

  const { rowCount } = await getPool().query("SELECT id FROM energy_hour.track WHERE id=$1", [trackId]);
  if (!rowCount) return json(404, { error: "Track not found." });

  // The media job's limiter (see media-job/src/loudness.js) is on unless
  // the upload switches it off; only audio uses it.
  const limiter = kind === "audio" ? input.limiter !== false : true;

  const uploadId = randomUUID();
  const extension = contentType === "audio/mpeg" ? "mp3" : contentType === "audio/mp4" || contentType === "audio/x-m4a" ? "m4a" : contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : kind === "audio" ? "wav" : "jpg";
  const objectKey = `uploads/${trackId}/${uploadId}.${extension}`;
  await getPool().query(
    `INSERT INTO energy_hour.track_upload(id,track_id,kind,object_key,content_type,state,limiter)
     VALUES ($1,$2,$3,$4,$5,'requested',$6)`,
    [uploadId, trackId, kind, objectKey, contentType, limiter]
  );
  const url = await getSignedUrl(getS3(), new PutObjectCommand({
    Bucket: required("ADMIN_UPLOAD_BUCKET"),
    Key: objectKey,
    ContentType: contentType,
    CacheControl: "no-store"
  }), { expiresIn: 900 });
  return json(200, { uploadId, objectKey, url, expiresIn: 900 });
}

async function markUploaded(event, trackId) {
  const bytes = decodeBody(event);
  let input;
  try { input = JSON.parse(bytes.toString("utf8")); } catch { return json(400, { error: "Invalid JSON." }); }
  const uploadId = String(input.uploadId || "");
  if (!/^[0-9a-f-]{36}$/i.test(uploadId)) return json(400, { error: "Invalid upload ID." });
  const result = await getPool().query(
    `UPDATE energy_hour.track_upload SET state='uploaded',updated_at=now()
     WHERE id=$1 AND track_id=$2 AND state='requested'`,
    [uploadId, trackId]
  );
  if (!result.rowCount) return json(404, { error: "Upload not found." });
  await getPool().query(
    `UPDATE energy_hour.track SET status='uploaded',updated_at=now()
     WHERE id=$1 AND status='draft'`,
    [trackId]
  );
  return json(200, { ok: true });
}

async function streamToBuffer(body) {
  const bytes = await body.transformToByteArray();
  return Buffer.from(bytes);
}

async function failUpload(trackId, uploadId, reason) {
  await getPool().query(
    `UPDATE energy_hour.track_upload SET state='failed', failure_reason=$1, updated_at=now() WHERE id=$2`,
    [reason, uploadId]
  );
  // A published track keeps playing what it has; only the upload failed.
  await getPool().query(
    "UPDATE energy_hour.track SET status='failed', updated_at=now() WHERE id=$1 AND submitted_at IS NULL",
    [trackId]
  );
  await getPool().query(
    "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'validate-upload-failed',$2)",
    [randomUUID(), trackId]
  );
}

async function validateUpload(trackId, uploadId) {
  if (!/^[0-9a-f-]{36}$/i.test(uploadId)) return json(400, { error: "Invalid upload ID." });
  const { rows } = await getPool().query(
    "SELECT id, kind, object_key, state FROM energy_hour.track_upload WHERE id=$1 AND track_id=$2",
    [uploadId, trackId]
  );
  const upload = rows[0];
  if (!upload) return json(404, { error: "Upload not found." });
  if (upload.state === "validated") return json(200, { ok: true, state: "validated" });
  if (upload.state !== "uploaded") return json(409, { error: "Upload is not ready to validate." });

  const bucket = required("ADMIN_UPLOAD_BUCKET");
  try {
    const head = await getS3().send(new HeadObjectCommand({ Bucket: bucket, Key: upload.object_key }));
    assertUploadSize(upload.kind, head.ContentLength);

    const object = await getS3().send(new GetObjectCommand({ Bucket: bucket, Key: upload.object_key }));
    const buffer = await streamToBuffer(object.Body);
    const sha256 = sha256Hex(buffer);

    let durationSeconds = null;
    let dimensions = null;
    if (upload.kind === "audio") {
      ({ durationSeconds } = await validateAudioBuffer(buffer));
    } else if (upload.kind === "cover") {
      dimensions = validateImageBuffer(buffer);
    }

    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE energy_hour.track_upload SET state='validated', byte_size=$1, sha256=$2, updated_at=now() WHERE id=$3`,
        [head.ContentLength, sha256, uploadId]
      );
      // Until media-job has processed a track, its keys point at the
      // upload itself. Once it has, they point at the published media,
      // which keeps playing: a new file for a published track only queues
      // it for media-job again (status 'uploaded'), which swaps the media
      // in the playlist when it is done. A key under uploads/ is never
      // published, so it can simply be replaced.
      const keepPublished = (column) =>
        `CASE WHEN ${column} IS NOT NULL AND ${column} NOT LIKE 'uploads/%' THEN ${column} ELSE $1 END`;
      if (upload.kind === "audio") {
        await client.query(
          `UPDATE energy_hour.track SET audio_object_key=${keepPublished("audio_object_key")}, duration_seconds=$2, updated_at=now() WHERE id=$3`,
          [upload.object_key, durationSeconds, trackId]
        );
      } else if (upload.kind === "cover") {
        await client.query(
          `UPDATE energy_hour.track SET cover_object_key=${keepPublished("cover_object_key")}, updated_at=now() WHERE id=$2`,
          [upload.object_key, trackId]
        );
      }
      await client.query(
        "UPDATE energy_hour.track SET status='uploaded', failure_reason=NULL, updated_at=now() " +
        "WHERE id=$1 AND submitted_at IS NOT NULL AND status IN ('ready','published','failed')",
        [trackId]
      );
      await client.query(
        "INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,'validate-upload',$2)",
        [randomUUID(), trackId]
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    return json(200, { ok: true, state: "validated", byteSize: head.ContentLength, sha256, durationSeconds, dimensions });
  } catch (error) {
    const reason = error instanceof ValidationError ? error.message : "Filen kunde inte valideras.";
    if (!(error instanceof ValidationError)) console.error("Upload validation error", error);
    await failUpload(trackId, uploadId, reason);
    return json(422, { error: reason });
  }
}

// ---- Pictures for the song's scene ----
// They have a table of their own (track_image), apart from track_upload: a
// track has several, and a new one must not put the whole track back in
// media-job's queue. media-job renders them once the track is published.

const IMAGE_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const IMAGE_UPLOAD_SECONDS = 900;

async function routeImages(event, method, trackId, imageId, validate) {
  if (imageId && !UUID_PATTERN.test(imageId)) return json(404, { error: "Bilden finns inte." });
  let input = {};
  if (method !== "DELETE" && !validate) {
    const bytes = decodeBody(event);
    if (bytes.length > MAX_BODY_BYTES) return json(413, { error: "Request too large." });
    try { input = JSON.parse(bytes.toString("utf8")); } catch { return json(400, { error: "Invalid JSON." }); }
  }
  try {
    if (!imageId && method === "POST") return await addImage(trackId, input);
    if (!imageId && method === "PUT") return await orderImages(trackId, input);
    if (validate && method === "POST") return await validateImage(trackId, imageId);
    if (imageId && !validate && method === "PATCH") return await focusImage(trackId, imageId, input);
    if (imageId && !validate && method === "DELETE") return await deleteImage(trackId, imageId);
  } catch (error) {
    if (error instanceof ValidationError) return json(422, { error: error.message });
    throw error;
  }
  return json(404, { error: "Not found." });
}

function auditImage(action, trackId) {
  return getPool().query("INSERT INTO energy_hour.admin_audit(id,action,track_id) VALUES($1,$2,$3)", [randomUUID(), action, trackId]);
}

// What listeners see only changes for a published track, and only with a
// picture that has been rendered.
async function publishImages(trackId) {
  const { rowCount } = await getPool().query("SELECT 1 FROM energy_hour.track WHERE id=$1 AND submitted_at IS NOT NULL", [trackId]);
  if (rowCount) await publishTrackEntry(trackId);
}

async function addImage(trackId, input) {
  const extension = Object.hasOwn(IMAGE_TYPES, input?.contentType) ? IMAGE_TYPES[input.contentType] : null;
  if (!extension) return json(415, { error: "Välj en bild i formatet JPEG, PNG eller WebP." });
  // An upload that never came is given up once its address has expired.
  await getPool().query(
    "DELETE FROM energy_hour.track_image WHERE track_id=$1 AND state='requested' AND created_at < now() - make_interval(secs => $2)",
    [trackId, IMAGE_UPLOAD_SECONDS]
  );
  const id = randomUUID();
  const uploadKey = `uploads/${trackId}/${id}.${extension}`;
  const { rowCount } = await getPool().query(
    `INSERT INTO energy_hour.track_image(id,track_id,upload_key,position)
     SELECT $1::uuid,$2,$3,coalesce(max(position),0)+1 FROM energy_hour.track_image WHERE track_id=$2
     HAVING count(*) < $4`,
    [id, trackId, uploadKey, MAX_SCENE_IMAGES]
  );
  if (!rowCount) return json(409, { error: `En låt kan ha högst ${MAX_SCENE_IMAGES} bilder i scenen.` });
  const url = await getSignedUrl(getS3(), new PutObjectCommand({
    Bucket: required("ADMIN_UPLOAD_BUCKET"),
    Key: uploadKey,
    ContentType: input.contentType,
    CacheControl: "no-store"
  }), { expiresIn: IMAGE_UPLOAD_SECONDS });
  return json(201, { id, url });
}

async function findImage(trackId, imageId) {
  const { rows: [image] } = await getPool().query("SELECT * FROM energy_hour.track_image WHERE id=$1 AND track_id=$2", [imageId, trackId]);
  return image;
}

function deleteObjects(bucket, keys) {
  return getS3().send(new DeleteObjectsCommand({ Bucket: required(bucket), Delete: { Objects: keys.map((Key) => ({ Key })) } }));
}

async function validateImage(trackId, imageId) {
  const image = await findImage(trackId, imageId);
  if (!image) return json(404, { error: "Bilden finns inte." });
  if (image.state === "requested") {
    const object = { Bucket: required("ADMIN_UPLOAD_BUCKET"), Key: image.upload_key };
    try {
      const head = await getS3().send(new HeadObjectCommand(object));
      assertUploadSize("image", head.ContentLength);
      validateSceneImage(await streamToBuffer((await getS3().send(new GetObjectCommand(object))).Body));
    } catch (error) {
      // Nothing of a refused picture is kept.
      await getPool().query("DELETE FROM energy_hour.track_image WHERE id=$1", [imageId]);
      await deleteObjects("ADMIN_UPLOAD_BUCKET", [image.upload_key]).catch(() => {});
      if (error instanceof ValidationError) throw error;
      console.error("Picture validation error", error);
      throw new ValidationError("Bilden kunde inte kontrolleras. Försök igen.");
    }
    await getPool().query("UPDATE energy_hour.track_image SET state='validated', updated_at=now() WHERE id=$1 AND state='requested'", [imageId]);
    await auditImage("add-image", trackId);
  }
  return json(200, { image: await imageForAdmin(await findImage(trackId, imageId) || image) });
}

async function orderImages(trackId, input) {
  const { rows } = await getPool().query("SELECT id FROM energy_hour.track_image WHERE track_id=$1 AND state <> 'requested'", [trackId]);
  const order = validateImageOrder(input, rows.map(({ id }) => id));
  await getPool().query(
    `UPDATE energy_hour.track_image i SET position=o.position, updated_at=now()
     FROM unnest($2::uuid[]) WITH ORDINALITY AS o(id, position) WHERE i.id=o.id AND i.track_id=$1`,
    [trackId, order]
  );
  await publishImages(trackId);
  return json(200, { ok: true });
}

async function focusImage(trackId, imageId, input) {
  const { rowCount } = await getPool().query(
    "UPDATE energy_hour.track_image SET focus_x=$3, focus_y=$4, updated_at=now() WHERE id=$1 AND track_id=$2",
    [imageId, trackId, ...validateImageFocus(input)]
  );
  if (!rowCount) return json(404, { error: "Bilden finns inte." });
  await publishImages(trackId);
  return json(200, { ok: true });
}

// Takes the picture out of the playlist first, then removes its files. A page
// that is already open shows the cover instead (see trakks-scene.js).
async function deleteImage(trackId, imageId) {
  const { rows: [image] } = await getPool().query(
    "DELETE FROM energy_hour.track_image WHERE id=$1 AND track_id=$2 RETURNING upload_key, variants", [imageId, trackId]
  );
  if (!image) return json(404, { error: "Bilden finns inte." });
  await auditImage("delete-image", trackId);
  await publishImages(trackId);
  const files = [["ADMIN_UPLOAD_BUCKET", [image.upload_key]]];
  if (image.variants?.length) files.push(["ADMIN_MEDIA_BUCKET", image.variants.map(({ key }) => key)]);
  for (const [bucket, keys] of files) {
    await deleteObjects(bucket, keys).catch((error) => console.error(`Could not delete the files of picture ${imageId}`, error));
  }
  return json(200, { ok: true });
}

export async function handle(event = {}) {
  let response;
  try {
    response = await route(event);
  } finally {
    // Also when the request failed: a playlist may have been written first.
    // Awaited, since the function can be frozen once it has answered.
    await buildSignal.send();
  }
  // HEAD gets the same status and headers as GET, without a body.
  if (String(event.httpMethod || "GET").toUpperCase() === "HEAD") return { ...response, body: "" };
  return response;
}

async function route(event) {
  const rawMethod = String(event.httpMethod || "GET").toUpperCase();
  const method = rawMethod === "HEAD" ? "GET" : rawMethod;
  const path = String(event.path || "/").replace(/\/+$/, "") || "/";
  if (method === "GET" && path === "/health") return json(200, { ok: true });
  if (method === "GET" && (path === "/" || path === "/admin")) {
    return { statusCode: 200, headers: { ...baseHeaders(), "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }, body: adminHtml };
  }
  if (method === "GET" && STATIC_FILES.has(path)) {
    const { type, bytes, cache = "public, max-age=86400" } = STATIC_FILES.get(path);
    return {
      statusCode: 200,
      headers: { ...baseHeaders(), "Content-Type": type, "Cache-Control": cache },
      body: bytes.toString("base64"),
      isBase64Encoded: true
    };
  }
  if (method === "GET" && path === "/robots.txt") {
    return { statusCode: 200, headers: { ...baseHeaders(), "Content-Type": "text/plain; charset=utf-8" }, body: "User-agent: *\nDisallow: /\n" };
  }
  if (method === "POST" && path === "/api/logout") {
    const secure = process.env.ADMIN_LOCAL_DEV ? "" : " Secure;";
    return json(200, { ok: true }, {
      "Set-Cookie": `the_energy_hour_admin=;${secure} HttpOnly; SameSite=Strict; Path=/; Max-Age=0`
    });
  }
  if (method === "POST" && path === "/api/login/start") return loginStart(event);
  if (method === "POST" && path === "/api/login/verify") return loginVerify(event);
  if (method === "POST" && path === "/api/signup") return signup(event);
  if (method === "POST" && path === "/api/passphrase/forgot") return passphraseForgot(event);
  if (method === "POST" && path === "/api/passphrase/reset") return passphraseReset(event);

  const user = await auth(event);
  if (!user) return json(401, { error: "Sign in required." });
  if (method === "GET" && path === "/api/session") return json(200, { ok: true, email: user.email, role: user.role });
  if (method === "GET" && path === "/api/workspaces") return listWorkspaces(user);
  const workspaceRoute = path.match(/^\/api\/workspaces\/([^/]+)\/(artists|jobs|members|invites)(?:\/([^/]+)\/(resend))?$/);
  if (workspaceRoute) {
    const [, workspaceId, part, inviteId, inviteAction] = workspaceRoute;
    const workspace = await findWorkspace(user, workspaceId);
    if (!workspace) return json(404, { error: "Arbetsutrymmet finns inte." });
    if (part === "artists" && !inviteId && method === "GET") return listArtists(user, workspace);
    if (part === "artists" && !inviteId && method === "POST") return manageArtist(event, method, null, user, workspace);
    if (part === "jobs" && !inviteId && method === "GET") return listJobs(user, workspace);
    if (part === "members" && !inviteId && method === "GET") return listMembers(workspace);
    if (part === "invites" && !inviteId && method === "POST") return createInvite(event, workspace, user);
    if (part === "invites" && inviteAction === "resend" && method === "POST") return resendInvite(workspace, inviteId, user);
    return json(404, { error: "Not found." });
  }
  const artistMatch = path.match(/^\/api\/artists\/([^/]+)$/);
  if (artistMatch && (method === "GET" || method === "PUT")) return manageArtist(event, method, artistMatch[1], user);
  if (artistMatch && method === "DELETE") return deleteArtist(artistMatch[1], user);
  const publishMatch = path.match(/^\/api\/artists\/([^/]+)\/publish$/);
  if (publishMatch && method === "POST") return publishArtist(publishMatch[1], user);
  const trackRoute = path.match(/^\/api\/tracks(?:\/([^/]+)(?:\/(submit|move|originals|upload-url|uploaded|uploads\/([^/]+)\/validate|images(?:\/([^/]+)(\/validate)?)?))?)?$/);
  if (trackRoute) return routeTracks(event, method, trackRoute, user);
  if (method === "GET" && path === "/") return json(200, { ok: true, ui: "/admin" });
  return json(404, { error: "Not found." });
}

async function routeTracks(event, method, [, trackId, action, uploadId, imageId, validate], user) {
  const artistId = Object.entries(event.headers || {})
    .find(([key]) => key.toLowerCase() === "x-artist-id")?.[1];
  if (typeof artistId !== "string" || !UUID_PATTERN.test(artistId)) {
    return json(400, { error: "Välj en artist." });
  }
  const [artist] = await accessibleArtists(user, { artistId });
  if (!artist) return json(404, { error: "Artisten finns inte." });

  if (!trackId) {
    if (method === "GET") return listTracks(artist);
    if (method === "POST") return createTrack(artist);
  } else {
    // The draft's artist assignment is fixed. Check ownership before
    // changing anything or granting access to an upload.
    const { rowCount } = await getPool().query(
      "SELECT 1 FROM energy_hour.track WHERE id=$1 AND artist_id=$2", [trackId, artist.id]
    );
    if (!rowCount) return json(404, { error: "Track not found." });
    if (action?.startsWith("images")) return routeImages(event, method, trackId, imageId, Boolean(validate));
    if (method === "PATCH" && !action) return updateTrack(event, trackId, user);
    if (method === "DELETE" && !action) return deleteTrack(trackId);
    if (method === "GET" && action === "originals") return searchOriginals(event, trackId, artist, user);
    if (method === "GET" && action === "move") return listMoveTargets(trackId, artist, user);
    if (method === "POST") {
      if (action === "move") return moveTrack(event, trackId, artist, user);
      if (action === "submit") return submitTrack(trackId, artist);
      if (action === "upload-url") return uploadUrl(event, trackId);
      if (action === "uploaded") return markUploaded(event, trackId);
      if (uploadId) return validateUpload(trackId, uploadId);
    }
  }
  return json(404, { error: "Not found." });
}
