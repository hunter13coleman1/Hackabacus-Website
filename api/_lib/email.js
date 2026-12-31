import { query } from './db.js';

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Links to our own site: a bare address, or [words](address). Other addresses stay plain text,
// so nothing a customer typed as their name can become a link.
const LINK = /\[([^\]]+)\]\((https:\/\/www\.hackabacus\.com\/[^\s)]*)\)|https:\/\/www\.hackabacus\.com\/[^\s]*[^\s.,)]/g;
const linkHtml = (line) => escapeHtml(line).replace(LINK, (url, words, target) => `<a href="${target || url}">${words || url}</a>`);
const linkText = (line) => line.replace(LINK, (url, words, target) => (words ? `${words} (${target})` : url));

const REPLY_TO = 'hunter@hackabacus.com';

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

// Licenses whose owner still needs the "please update" email.
const NEEDS_UPDATE_EMAIL = `update_emailed_at is null and customer_email is not null and source <> 'stripe'
  and status = 'active' and (expires_at is null or expires_at > now())`;

const updateEmail = (rows) => ({
  to: rows[0].customer_email,
  subject: 'Please update Hackabacus (your license key is inside)',
  lines: [
    greeting(rows[0]),
    'Please install the latest version of Hackabacus. Licenses now run on our own system, and older versions will stop working after March 31, 2027.',
    'Close Excel and PowerPoint, then [download the latest version](https://www.hackabacus.com/download) and run the installer.',
    'You should stay activated. If Hackabacus ever asks for a license key, open the Hackabacus tab, click Activate, and paste this:',
    ...rows.map((l) => l.key),
    'If other people use this key, please forward this email to them.',
    'The update is free and your key stays the same.',
    'Hunter, Hackabacus',
  ],
  code: rows.map((l) => l.key),
});

/** Send the owner a sample of the "please update" email, with a made-up key. */
export const sendSampleUpdateEmail = () => sendEmail(updateEmail([
  { customer_name: 'Sample Customer', customer_email: REPLY_TO, key: '00000000-0000-4000-8000-000000000000' }]));

export async function countUpdateEmails() {
  const { rows: [counts] } = await query(
    `select count(distinct lower(customer_email)) filter (where ${NEEDS_UPDATE_EMAIL}) as customers_waiting,
            count(*) filter (where ${NEEDS_UPDATE_EMAIL}) as licenses_waiting,
            count(*) filter (where update_emailed_at is not null) as licenses_emailed
       from licenses`);
  return counts;
}

/** Email each customer once, with all their keys. Failures stay waiting for the next run. */
export async function sendUpdateEmails(limit, pauseMs = 600) {
  const { rows: customers } = await query(
    `select lower(customer_email) as email from licenses where ${NEEDS_UPDATE_EMAIL} group by 1 order by min(id) limit $1`, [limit]);
  const result = { sent: 0, failed: 0 };
  for (const { email } of customers) {
    // Claim before sending, so overlapping runs cannot email anyone twice.
    const { rows } = await query(
      `update licenses set update_emailed_at = now() where lower(customer_email) = $1 and ${NEEDS_UPDATE_EMAIL} returning *`, [email]);
    if (!rows.length) continue;
    try {
      await sendEmail(updateEmail(rows));
      result.sent++;
    } catch (err) {
      await query('update licenses set update_emailed_at = null where id = any($1)', [rows.map((l) => l.id)]);
      console.error(`Update email for license ${rows[0].id} failed`, err.message);
      result.failed++;
    }
    await new Promise((resolve) => setTimeout(resolve, pauseMs)); // Resend limits requests per second
  }
  return result;
}

/** Each line becomes a paragraph, with links to our site clickable. Lines equal to `code` (a string or a list) are shown in a box. */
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
      reply_to: REPLY_TO,
      to: [to],
      subject,
      text: lines.map(linkText).join('\n\n'),
      html: lines.map((l) => ([code].flat().includes(l)
        ? `<p style="font:16px monospace;background:#F5F3EE;padding:12px">${escapeHtml(l)}</p>`
        : `<p>${linkHtml(l)}</p>`)).join(''),
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Resend returned ${res.status}: ${await res.text()}`);
}
