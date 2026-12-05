export function buildSignInEmail(code) {
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) throw new TypeError("Expected a six-digit sign-in code");

  const subject = "Din engångskod till Trakks Admin";
  const expiry = "Koden gäller i 10 minuter.";
  const ignore = "Om du inte försökte logga in kan du bortse från mejlet.";
  const text = [subject, code, expiry, ignore].join("\n\n");
  const font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
  const html = `<!doctype html>
<html lang="sv">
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
<h1 style="margin:0 0 18px;font-size:24px;line-height:1.25">Din engångskod</h1>
<table role="presentation" cellpadding="0" cellspacing="0" border="0">
<tr><td style="background:#faf6f0;border-left:3px solid #ffa733;border-radius:8px;padding:12px 16px;color:#1b1820;font-family:Consolas,Menlo,monospace;font-size:30px;font-weight:700;letter-spacing:4px">${code}</td></tr>
</table>
<p style="margin:16px 0 0;font-size:15px;line-height:1.5;color:#3d3842">${expiry}</p>
</td></tr>
<tr><td style="padding:16px 4px 0;font-family:${font};font-size:13px;line-height:1.5;color:#625b66">${ignore}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
  return { subject, text, html };
}
