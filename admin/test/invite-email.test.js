import test from "node:test";
import assert from "node:assert/strict";
import { buildInviteEmail } from "../src/invite-email.js";

const base = {
  email: "kim@example.com",
  workspaceName: "The Energy Hour",
  inviterEmail: "owner@example.com",
  adminOrigin: "https://admin.trakks.org/"
};

test("the invitation links to Skapa konto and names the address and role", () => {
  const mail = buildInviteEmail({ ...base, role: "editor" });
  assert.equal(mail.subject, "Du är inbjuden till Trakks som redaktör för The Energy Hour");
  assert.match(mail.html, /href="https:\/\/admin\.trakks\.org\/#skapa-konto\?email=kim%40example\.com"/);
  assert.match(mail.html, /kim@example\.com/);
  assert.match(mail.html, /<h1[^>]*>Du är inbjuden till Trakks som redaktör för The Energy Hour<\/h1>/);
  assert.match(mail.text, /1\. Öppna https:\/\/admin\.trakks\.org\/#skapa-konto\?email=kim%40example\.com/);
});

test("the invitation link preserves an email alias", () => {
  const mail = buildInviteEmail({ ...base, email: "kim+trakks@example.com" });
  const link = new URL(mail.text.match(/https:\/\/[^\s]+/)[0]);
  assert.equal(new URLSearchParams(link.hash.split("?")[1]).get("email"), "kim+trakks@example.com");
});

test("an owner invitation explains the owner's rights", () => {
  const mail = buildInviteEmail({ ...base, role: "owner" });
  assert.match(mail.text, /Ägare: .*bjuda in medlemmar/);
  assert.match(mail.html, /som ägare för The Energy Hour/);
});

test("names from the database are escaped in the HTML", () => {
  const mail = buildInviteEmail({ ...base, role: "editor", workspaceName: "<b>Band & co</b>" });
  assert.doesNotMatch(mail.html, /<b>Band/);
  assert.match(mail.html, /&lt;b&gt;Band &amp; co&lt;\/b&gt;/);
});
