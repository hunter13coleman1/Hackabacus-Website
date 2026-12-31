import { query } from './db.js';

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const greeting = ({ customer_name: name }) => (name ? `Hi ${name.split(' ')[0]},` : 'Hi,');

export async function sendLicenseEmail(license) {
  if (!license.customer_email) throw new Error(`License ${license.id} has no customer email`);

  const lines = [
    greeting(license),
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

/**
 * Email every key bought with this address to that address, at most once an hour.
 * Does nothing for unknown addresses, so callers must not say whether one was found.
 */
export async function resendLicenseKeys(email) {
  // Claim the send first, so repeated or simultaneous requests produce one email.
  const { rows } = await query(
    `update licenses l set key_emailed_at = now()
       from (select id, key_emailed_at from licenses
              where lower(customer_email) = $1 and status <> 'disabled'
                and (key_emailed_at is null or key_emailed_at < now() - interval '1 hour')
              for update) old
      where l.id = old.id
      returning l.*, old.key_emailed_at as previously_emailed_at`, [email]);
  if (!rows.length) return;
  rows.sort((a, b) => b.created_at - a.created_at);

  const expired = (l) => l.status === 'expired' || (l.expires_at && l.expires_at < new Date());
  try {
    await sendEmail({
      to: rows[0].customer_email,
      subject: rows.length > 1 ? 'Your Hackabacus license keys' : 'Your Hackabacus license key',
      lines: [
        greeting(rows[0]),
        rows.length > 1 ? 'Here are the Hackabacus license keys for this email address:' : 'Here is your Hackabacus license key:',
        ...rows.flatMap((l) => (expired(l) ? ['This license has expired:', l.key] : [l.key])),
        'In Excel or PowerPoint, open the Hackabacus tab, click Activate, and paste the key.',
        'Need to install it again? https://www.hackabacus.com/download',
        'If you did not ask for this, you can ignore it. Questions? Just reply.',
      ],
      code: rows.map((l) => l.key),
    });
  } catch (err) {
    for (const l of rows) await query('update licenses set key_emailed_at = $2 where id = $1', [l.id, l.previously_emailed_at]);
    throw err;
  }
}

/** Each line becomes a paragraph. Lines equal to `code` (a string or a list) are shown in a box. */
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
      html: lines.map((l) => ([code].flat().includes(l)
        ? `<p style="font:16px monospace;background:#F5F3EE;padding:12px">${escapeHtml(l)}</p>`
        : `<p>${escapeHtml(l)}</p>`)).join(''),
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Resend returned ${res.status}: ${await res.text()}`);
}
