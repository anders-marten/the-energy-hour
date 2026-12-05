// The invitation email. Mail clients ignore most CSS, so the HTML is a
// single-column table with inline styles, light by design, and a plain-text
// twin with the same steps.

const ROLE_TEXT = {
  editor: {
    name: "Redaktör",
    lower: "redaktör",
    can: "Du kan ladda upp, redigera och publicera låtar för artisterna i utrymmet, även låtar som redan är publicerade."
  },
  owner: {
    name: "Ägare",
    lower: "ägare",
    can: "Du kan ladda upp och publicera låtar, bjuda in medlemmar och lägga till och publicera artister så länge det finns platser."
  }
};

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

export function buildInviteEmail({ email, workspaceName, role, inviterEmail, adminOrigin }) {
  const roleText = ROLE_TEXT[role] || ROLE_TEXT.editor;
  const signupUrl = `${adminOrigin.replace(/\/+$/, "")}/#skapa-konto?email=${encodeURIComponent(email)}`;
  const host = new URL(adminOrigin).host;
  const headline = `Du är inbjuden till Trakks som ${roleText.lower} för ${workspaceName}`;
  const subject = headline;
  const preheader = `Inbjudan från ${inviterEmail}. Skapa ett konto i Trakks Admin för att komma in.`;

  const text = [
    headline,
    `Inbjudan kommer från ${inviterEmail}.`,
    `${roleText.name}: ${roleText.can}`,
    `Så kommer du in:\n1. Öppna ${signupUrl}\n2. Skapa ett konto med ${email} och en passphrase du väljer.\n\nHar du redan ett konto loggar du in som vanligt. ${workspaceName} finns då i din väljare.`,
    `Inbjudan gäller bara ${email}. Väntade du dig inte det här kan du bortse från mejlet.`
  ].join("\n\n");

  const e = {
    email: escapeHtml(email),
    workspace: escapeHtml(workspaceName),
    inviter: escapeHtml(inviterEmail),
    url: escapeHtml(signupUrl),
    host: escapeHtml(host)
  };
  const font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
  const html = `<!doctype html>
<html lang="sv">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f3efe9">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3efe9">
<tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px">
<tr><td style="padding:0 4px 16px;font-family:${font};font-size:16px;color:#1b1820"><strong>Trakks</strong> <span style="color:#7a7480">Admin</span></td></tr>
<tr><td style="background:#ffffff;border:1px solid #e6e0d8;border-radius:16px;padding:32px 28px;font-family:${font};color:#1b1820">
<p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#a35a00">Inbjudan</p>
<h1 style="margin:0 0 14px;font-size:24px;line-height:1.25;font-weight:700;color:#1b1820">${escapeHtml(headline)}</h1>
<p style="margin:0 0 20px;font-size:16px;line-height:1.55;color:#3d3842">Inbjudan kommer från <a href="mailto:${e.inviter}" style="color:#3d3842;text-decoration:none;font-weight:600">${e.inviter}</a>.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px">
<tr><td style="background:#faf6f0;border-left:3px solid #ffa733;border-radius:8px;padding:14px 16px;font-size:15px;line-height:1.5;color:#3d3842"><strong style="display:block;color:#1b1820">${escapeHtml(roleText.name)}</strong>${escapeHtml(roleText.can)}</td></tr>
</table>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px">
<tr><td style="border-radius:10px;background:#ffa733"><a href="${e.url}" style="display:inline-block;padding:14px 24px;font-family:${font};font-size:16px;font-weight:700;color:#1b1110;text-decoration:none;border-radius:10px">Skapa konto i Trakks Admin</a></td></tr>
</table>
<p style="margin:0 0 8px;font-size:15px;line-height:1.55;color:#3d3842">Skapa kontot med <strong style="color:#1b1820">${e.email}</strong> och en passphrase du väljer.</p>
<p style="margin:0;font-size:15px;line-height:1.55;color:#3d3842">Har du redan ett konto loggar du in som vanligt. ${e.workspace} finns då i din väljare.</p>
</td></tr>
<tr><td style="padding:18px 4px 0;font-family:${font};font-size:13px;line-height:1.5;color:#7a7480">
Inbjudan gäller bara ${e.email}. Väntade du dig inte det här kan du bortse från mejlet.<br>
Fungerar inte knappen? Gå till <a href="${e.url}" style="color:#7a7480">${e.host}</a>.
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  return { subject, text, html };
}
