// Pure rules for workspaces, members and invitations. The database work
// lives in handler.js; these stay testable without a database.

export const WORKSPACE_ROLES = ["owner", "editor"];
export const MIN_PASSPHRASE_LENGTH = 12;
// Skicka igen waits this long after the last email to the same address.
export const INVITE_RESEND_SECONDS = 60;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(value) {
  return String(value ?? "").trim().toLowerCase();
}

export function validEmail(email) {
  return email.length > 0 && email.length <= 254 && EMAIL_PATTERN.test(email);
}

export function validateInvite(input) {
  const email = normalizeEmail(input?.email);
  if (!validEmail(email)) throw new Error("Skriv en giltig e-postadress.");
  const role = String(input?.role ?? "editor");
  if (!WORKSPACE_ROLES.includes(role)) throw new Error("Välj Redaktör eller Ägare.");
  return { email, role };
}

export function validateSignup(input) {
  const email = normalizeEmail(input?.email);
  if (!validEmail(email)) throw new Error("Skriv en giltig e-postadress.");
  return { email, passphrase: validateNewPassphrase(input?.passphrase) };
}

// A passphrase someone chooses, at signup or after a forgotten one.
export function validateNewPassphrase(value) {
  const passphrase = String(value ?? "");
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Passphrasen behöver minst ${MIN_PASSPHRASE_LENGTH} tecken.`);
  }
  if (passphrase.length > 1024) throw new Error("Passphrasen är för lång.");
  return passphrase;
}

// A forgotten-passphrase link lasts this long, and a new one for the same
// account can be requested this often.
export const RESET_LINK_MINUTES = 30;
export const RESET_REQUEST_SECONDS = 120;
export const RESET_REQUESTS_PER_HOUR = 5;

// The token travels in the link's fragment; it is 32 random bytes, so a plain
// SHA-256 is enough to store it without keeping the token itself.
export const RESET_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

// The role a user acts with in a workspace: a superadmin manages every
// workspace like an owner, without being listed as a member.
export function effectiveRole(user, memberRole) {
  if (memberRole) return memberRole;
  return user?.role === "superadmin" ? "owner" : null;
}

// Whether another artist fits. Every saved artist counts.
export function artistSlotsLeft(limit, count) {
  return Math.max(0, Number(limit) - Number(count));
}

export function inviteResendWait(sentAt, now = Date.now()) {
  const elapsed = (now - new Date(sentAt).getTime()) / 1000;
  return Math.max(0, Math.ceil(INVITE_RESEND_SECONDS - elapsed));
}
