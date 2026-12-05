// Emails for a forgotten passphrase: the link to choose a new one, and the
// notice afterwards. Same light, single-column layout as the sign-in code.

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function layout(title, body, footer) {
  return `<!doctype html>
<html lang="sv">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background:#f3efe9">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3efe9">
<tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px">
<tr><td style="padding:0 4px 16px;font-family:${FONT};font-size:16px;color:#1b1820"><strong>Trakks</strong> <span style="color:#7a7480">Admin</span></td></tr>
<tr><td style="background:#ffffff;border:1px solid #e6e0d8;border-radius:16px;padding:28px 24px;font-family:${FONT};color:#1b1820">
${body}
</td></tr>
<tr><td style="padding:16px 4px 0;font-family:${FONT};font-size:13px;line-height:1.5;color:#625b66">${footer}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

export function buildResetEmail({ email, adminOrigin, token, minutes }) {
  const url = `${adminOrigin.replace(/\/+$/, "")}/#nytt-losenord?token=${encodeURIComponent(token)}&email=${encodeURIComponent(email)}`;
  const host = new URL(adminOrigin).host;
  const subject = "Välj ett nytt lösenord till Trakks Admin";
  const expiry = `Länken gäller i ${minutes} minuter och fungerar en gång.`;
  const ignore = "Bad du inte om det här kan du bortse från mejlet. Ditt nuvarande lösenord fortsätter att gälla.";
  const text = [subject, `Öppna länken och välj ett nytt lösenord för ${email}:\n${url}`, expiry, ignore].join("\n\n");
  const html = layout(subject, `<h1 style="margin:0 0 14px;font-size:24px;line-height:1.25">Välj ett nytt lösenord</h1>
<p style="margin:0 0 20px;font-size:16px;line-height:1.55;color:#3d3842">Någon bad om ett nytt lösenord för <strong style="color:#1b1820">${escapeHtml(email)}</strong>.</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px">
<tr><td style="border-radius:10px;background:#ffa733"><a href="${escapeHtml(url)}" style="display:inline-block;padding:14px 24px;font-family:${FONT};font-size:16px;font-weight:700;color:#1b1110;text-decoration:none;border-radius:10px">Välj nytt lösenord</a></td></tr>
</table>
<p style="margin:0;font-size:15px;line-height:1.5;color:#3d3842">${escapeHtml(expiry)}</p>`,
  `${escapeHtml(ignore)}<br>Fungerar inte knappen? Gå till <a href="${escapeHtml(url)}" style="color:#625b66">${escapeHtml(host)}</a>.`);
  return { subject, text, html, url };
}

export function buildPassphraseChangedEmail({ email }) {
  const subject = "Ditt lösenord till Trakks Admin är ändrat";
  const body = `Lösenordet för ${email} ändrades nyss. Alla andra inloggningar har loggats ut.`;
  const warn = "Var det inte du? Be om ett nytt lösenord på inloggningssidan direkt och kontakta den som administrerar ditt arbetsutrymme.";
  const text = [subject, body, warn].join("\n\n");
  const html = layout(subject, `<h1 style="margin:0 0 14px;font-size:24px;line-height:1.25">Ditt lösenord är ändrat</h1>
<p style="margin:0;font-size:16px;line-height:1.55;color:#3d3842">${escapeHtml(body)}</p>`,
  escapeHtml(warn));
  return { subject, text, html };
}
