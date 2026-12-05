import test from "node:test";
import assert from "node:assert/strict";
import { buildResetEmail, buildPassphraseChangedEmail } from "../src/passphrase-email.js";

const token = "A".repeat(43);

test("the reset link carries the token and the address in the fragment", () => {
  const mail = buildResetEmail({ email: "kim+t@example.com", adminOrigin: "https://admin.trakks.org/", token, minutes: 30 });
  assert.equal(mail.subject, "Välj ett nytt lösenord till Trakks Admin");
  const url = new URL(mail.url);
  assert.equal(url.origin + url.pathname, "https://admin.trakks.org/");
  const params = new URLSearchParams(url.hash.split("?")[1]);
  assert.equal(url.hash.split("?")[0], "#nytt-losenord");
  assert.deepEqual([params.get("token"), params.get("email")], [token, "kim+t@example.com"]);
  assert.match(mail.text, /gäller i 30 minuter/);
  assert.ok(mail.html.includes(`href="${mail.url.replaceAll("&", "&amp;")}"`));
});

test("addresses are escaped in the reset and notice emails", () => {
  const email = "<b>@example.com";
  assert.doesNotMatch(buildResetEmail({ email, adminOrigin: "https://admin.trakks.org", token, minutes: 30 }).html, /<b>@/);
  const notice = buildPassphraseChangedEmail({ email });
  assert.doesNotMatch(notice.html, /<b>@/);
  assert.match(notice.text, /Alla andra inloggningar har loggats ut/);
});
