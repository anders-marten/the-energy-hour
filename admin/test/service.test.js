import test from "node:test";
import assert from "node:assert/strict";
import { validateTrack, createSession, verifySession, randomChallengeCode, challengeHash, constantTimeEqual } from "../src/service.js";

test("validates track metadata", () => {
  const track = validateTrack({
    id: "test-track",
    slug: "test-track",
    title: "Test",
    release: { isrc: "SEAAA1234567", barcode: "12345678" }
  });
  assert.equal(track.title, "Test");
});

test("rejects invalid track data", () => {
  assert.throws(() => validateTrack({ id: "bad id", slug: "bad slug", title: "Test" }));
});

test("creates and verifies signed sessions", () => {
  const now = Date.now();
  const session = createSession("secret", "admin@example.com", now);
  assert.equal(verifySession("secret", session, now)?.email, "admin@example.com");
  assert.equal(verifySession("secret", session, now + 9 * 60 * 60 * 1000), null);
});

test("challenge codes are six digits and hashes compare", () => {
  for (let i = 0; i < 20; i++) assert.match(randomChallengeCode(), /^\d{6}$/);
  assert.equal(constantTimeEqual(challengeHash("123456"), challengeHash("123456")), true);
  assert.equal(constantTimeEqual(challengeHash("123456"), challengeHash("654321")), false);
});
