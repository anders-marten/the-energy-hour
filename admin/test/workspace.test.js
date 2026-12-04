import test from "node:test";
import assert from "node:assert/strict";
import {
  validateInvite, validateSignup, effectiveRole, artistSlotsLeft, inviteResendWait, normalizeEmail,
  MIN_PASSPHRASE_LENGTH, INVITE_RESEND_SECONDS
} from "../src/workspace.js";

test("an invitation is an address and a role, editor unless owner is chosen", () => {
  assert.deepEqual(validateInvite({ email: "  Kim@Example.COM " }), { email: "kim@example.com", role: "editor" });
  assert.deepEqual(validateInvite({ email: "kim@example.com", role: "owner" }), { email: "kim@example.com", role: "owner" });
  assert.throws(() => validateInvite({ email: "kim@example.com", role: "superadmin" }), /Redaktör eller Ägare/);
  assert.throws(() => validateInvite({ email: "kim" }), /giltig e-postadress/);
  assert.throws(() => validateInvite({}), /giltig e-postadress/);
});

test("signing up takes a valid address and a long enough passphrase", () => {
  const passphrase = "x".repeat(MIN_PASSPHRASE_LENGTH);
  assert.deepEqual(validateSignup({ email: "Kim@example.com", passphrase }), { email: "kim@example.com", passphrase });
  assert.throws(() => validateSignup({ email: "kim@example.com", passphrase: "short" }), /minst 12 tecken/);
  assert.throws(() => validateSignup({ email: "not an address", passphrase }), /giltig e-postadress/);
});

test("a superadmin acts as owner where they are not a member", () => {
  assert.equal(effectiveRole({ role: "superadmin" }, null), "owner");
  assert.equal(effectiveRole({ role: "superadmin" }, "editor"), "editor");
  assert.equal(effectiveRole({ role: "artist" }, "owner"), "owner");
  assert.equal(effectiveRole({ role: "artist" }, null), null);
});

test("artist places left never go below zero", () => {
  assert.equal(artistSlotsLeft(3, 2), 1);
  assert.equal(artistSlotsLeft(3, 3), 0);
  assert.equal(artistSlotsLeft(2, 3), 0);
});

test("an invitation can be sent again a minute after the last one", () => {
  const now = Date.parse("2026-12-04T12:00:00Z");
  assert.equal(inviteResendWait(new Date(now - 10_000).toISOString(), now), INVITE_RESEND_SECONDS - 10);
  assert.equal(inviteResendWait(new Date(now - 61_000).toISOString(), now), 0);
  assert.equal(normalizeEmail(null), "");
});
