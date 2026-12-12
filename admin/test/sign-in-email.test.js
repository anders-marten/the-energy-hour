import test from "node:test";
import assert from "node:assert/strict";
import { buildSignInEmail } from "../src/sign-in-email.js";

test("the sign-in email isolates the six digits in both message formats", () => {
  const mail = buildSignInEmail("123456");
  assert.equal(mail.subject, "Your Trakks Admin login verification code");
  assert.doesNotMatch(mail.subject, /\d/);
  assert.match(mail.text, /Your verification code is:\n\n123456\n\n/);
  assert.match(mail.html, /Your verification code is:<\/p>\s*<table[^>]*>\s*<tr><td[^>]*>\s*<div[^>]*>123456<\/div>\s*<\/td>/);
  assert.doesNotMatch(mail.html, /letter-spacing/i);
  assert.match(mail.text, /expires in 10 minutes/);
  assert.match(mail.text, /If this wasn't you:/);
  assert.match(mail.html, /<html lang="en">/);
});

test("the sign-in email refuses anything but a six-digit code", () => {
  for (const code of ["12345", "1234567", "12345a", 123456, "<b>12</b>"]) {
    assert.throws(() => buildSignInEmail(code), TypeError);
  }
});
