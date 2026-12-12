// The sign-in code email. It follows the shape mail clients recognise as a
// one-time code (Gmail's "copy code" card, for one): "verification code" in
// the subject, and a line ending in "Your verification code is:" right
// before the code, which stands alone in its own block. The code is kept out
// of the subject so it does not show on a lock screen.
export function buildSignInEmail(code) {
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) throw new TypeError("Expected a six-digit sign-in code");

  const subject = "Your Trakks Admin login verification code";
  const intro = "Someone is signing in to Trakks Admin with your email address and password.";
  const lead = "Your verification code is:";
  const expiry = "The code expires in 10 minutes. For your security, do not share it with anyone.";
  const notYouHeading = "If this wasn't you:";
  const notYou = "The sign-in attempt used your correct password. Change it now from the Trakks Admin sign-in page (\"Glömt lösenordet?\").";
  const text = [intro, lead, code, expiry, `${notYouHeading}\n${notYou}`].join("\n\n");
  const font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${subject}</title>
</head>
<body style="margin:0;padding:0;background:#f3efe9">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3efe9">
<tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px">
<tr><td style="padding:0 4px 16px;font-family:${font};font-size:16px;color:#1b1820"><strong>Trakks</strong> <span style="color:#7a7480">Admin</span></td></tr>
<tr><td style="background:#ffffff;border:1px solid #e6e0d8;border-radius:16px;padding:28px 24px;font-family:${font};color:#1b1820">
<p style="margin:0 0 16px;font-size:15px;line-height:1.5;color:#3d3842">${intro}</p>
<p style="margin:0 0 12px;font-size:17px;line-height:1.4;font-weight:600">${lead}</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0">
<tr><td style="background:#faf6f0;border-left:3px solid #ffa733;border-radius:8px;padding:12px 16px;color:#1b1820;font-family:Consolas,Menlo,monospace;font-size:30px;font-weight:700;letter-spacing:4px">${code}</td></tr>
</table>
<p style="margin:16px 0 0;font-size:15px;line-height:1.5;color:#3d3842">${expiry}</p>
</td></tr>
<tr><td style="padding:16px 4px 0;font-family:${font};font-size:13px;line-height:1.5;color:#625b66"><strong>${notYouHeading}</strong> ${notYou}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
  return { subject, text, html };
}
