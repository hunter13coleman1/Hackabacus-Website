import { resendLicenseKeys } from '../_lib/email.js';
import { json } from '../_lib/http.js';

const HELP = 'email support@hackabacus.com and we will send your key.';

// GET  /api/licenses/resend                    -> whether the form can be used yet
// POST /api/licenses/resend {"email": "..."}   -> emails that address its own keys
export const GET = () => json({ available: Boolean(process.env.RESEND_API_KEY) });

export async function POST(request) {
  if (!process.env.RESEND_API_KEY) return json({ error: `This is not available yet. Please ${HELP}` }, 503);

  // Requiring JSON stops other sites from posting this form from a visitor's browser.
  if (!(request.headers.get('content-type') || '').includes('application/json')) return json({ error: 'Send JSON.' }, 415);
  const body = await request.json().catch(() => null);
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) {
    return json({ error: 'Enter the email address you bought Hackabacus with.' }, 422);
  }

  try {
    await resendLicenseKeys(email);
    return json({ ok: true }); // the same answer whether or not we know the address
  } catch (err) {
    console.error('Could not resend a license key', err);
    return json({ error: `We could not send the email. Try again later, or ${HELP}` }, 503);
  }
}
