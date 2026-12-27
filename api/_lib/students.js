import { randomInt } from 'node:crypto';
import { query } from './db.js';
import { sendEmail } from './email.js';
import { STUDENT_COUPON } from './plans.js';
import { getStripe } from './stripe.js';

const MAX_EMAILS_PER_ADDRESS = 5;
const MAX_EMAILS_PER_HOUR = 200;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I/L

/** Lowercase, and drop any +tag so one inbox gets one code. Returns null unless it is a .edu address. */
export function studentEmail(raw) {
  const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  const match = /^([a-z0-9._%'-]+)(?:\+[^@\s]*)?@((?:[a-z0-9-]+\.)+edu)$/.exec(email);
  return match && email.length <= 254 ? `${match[1]}@${match[2]}` : null;
}

const newCode = () => `STUDENT-${Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}`;

/**
 * Email this address its one-use code. Receiving the email is what proves the address is theirs.
 * Does nothing if the code was used or was just sent, so callers must not say which case it was.
 */
export async function sendStudentCode(email, siteUrl) {
  const recent = await query("select count(*) as n from student_codes where last_sent_at > now() - interval '1 hour'");
  if (recent.rows[0].n >= MAX_EMAILS_PER_HOUR) throw new Error('Too many student code emails this hour');

  await query('insert into student_codes (email, code) values ($1, $2) on conflict (email) do nothing', [email, newCode()]);

  // Claim the send, so repeated or simultaneous requests produce one email.
  const { rows: [claim] } = await query(
    `update student_codes set last_sent_at = now(), sent_count = sent_count + 1
      where email = $1 and sent_count < $2
        and (last_sent_at is null or last_sent_at < now() - interval '10 minutes')
      returning *`, [email, MAX_EMAILS_PER_ADDRESS]);
  if (!claim) return;

  try {
    if (!(await ensurePromotionCode(claim))) return;
    await sendEmail({ to: email, subject: 'Your Hackabacus student code', ...studentMessage(claim.code, siteUrl) });
  } catch (err) {
    await query('update student_codes set last_sent_at = null, sent_count = sent_count - 1 where id = $1', [claim.id]);
    throw err;
  }
}

/** Create the code in Stripe the first time. Returns false if it was already used or turned off. */
async function ensurePromotionCode({ id, code }) {
  const { data: [existing] } = await getStripe().promotionCodes.list({ code, limit: 1 });
  if (existing) return existing.active;
  await getStripe().promotionCodes.create({
    promotion: { type: 'coupon', coupon: STUDENT_COUPON.id },
    code,
    max_redemptions: 1,
    metadata: { student_code_id: String(id) },
  });
  return true;
}

function studentMessage(code, siteUrl) {
  const link = (plan) => `${siteUrl}/api/checkout?plan=individual-${plan}&code=${code}`;
  return {
    code,
    lines: [
      'Hi,',
      'Here is your Hackabacus student code for 50% off. It works once.',
      code,
      'Choose a plan and the code is applied for you:',
      `Monthly, $7/month: ${link('monthly')}`,
      `Annual, $69.50/year: ${link('annual')}`,
      `One-time, $174.50: ${link('perpetual')}`,
      'Monthly and annual start with a 7-day trial. You are charged only after it ends, and you can cancel any time.',
      'Hackabacus needs Windows and desktop Excel. It does not run on a Mac.',
      'If you did not ask for this, ignore it. Questions? Just reply.',
    ],
  };
}
