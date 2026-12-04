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
  const passphrase = String(input?.passphrase ?? "");
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Passphrasen behöver minst ${MIN_PASSPHRASE_LENGTH} tecken.`);
  }
  if (passphrase.length > 1024) throw new Error("Passphrasen är för lång.");
  return { email, passphrase };
}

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
