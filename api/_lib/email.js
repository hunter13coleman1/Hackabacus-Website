const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export async function sendLicenseEmail(license) {
  if (!license.customer_email) throw new Error(`License ${license.id} has no customer email`);

  const greeting = license.customer_name ? `Hi ${license.customer_name.split(' ')[0]},` : 'Hi,';
  const lines = [
    greeting,
    'Thanks for buying Hackabacus. Your license key is:',
    license.key,
    '1. Download and install: https://www.hackabacus.com/download',
    '2. In Excel or PowerPoint, open the Hackabacus tab, click Activate, and paste the key.',
    'Keep this email in case you need the key again. If anything goes wrong, just reply.',
  ];

  await sendEmail({
    to: license.customer_email,
    subject: 'Your Hackabacus license key',
    lines,
    code: license.key,
    idempotencyKey: `license-${license.id}`,
  });
}

/** Each line becomes a paragraph. The line equal to `code` is shown in a box. */
export async function sendEmail({ to, subject, lines, code, idempotencyKey }) {
  if (!process.env.RESEND_API_KEY) throw new Error(`RESEND_API_KEY is not set, so "${subject}" was not emailed`);
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
      ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }),
    },
    body: JSON.stringify({
      from: process.env.LICENSE_EMAIL_FROM || 'Hackabacus <licenses@hackabacus.com>',
      reply_to: 'hunter@hackabacus.com',
      to: [to],
      subject,
      text: lines.join('\n\n'),
      html: lines.map((l) => (l === code
        ? `<p style="font:16px monospace;background:#F5F3EE;padding:12px">${escapeHtml(l)}</p>`
        : `<p>${escapeHtml(l)}</p>`)).join(''),
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Resend returned ${res.status}: ${await res.text()}`);
}
