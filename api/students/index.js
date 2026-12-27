import { json } from '../_lib/http.js';
import { checkoutProvider } from '../_lib/stripe.js';
import { sendStudentCode, studentEmail } from '../_lib/students.js';

// POST /api/students {"email": "name@school.edu"} -> emails a one-use student code
export async function POST(request) {
  if (checkoutProvider() !== 'stripe') return json({ error: 'Email support@hackabacus.com for the student price.' }, 503);

  // Requiring JSON stops other sites from posting this form from a visitor's browser.
  if (!(request.headers.get('content-type') || '').includes('application/json')) return json({ error: 'Send JSON.' }, 415);
  const body = await request.json().catch(() => null);
  const email = studentEmail(body?.email);
  if (!email) {
    return json({ error: 'Enter your .edu address. If your school uses another ending, email support@hackabacus.com.' }, 422);
  }

  try {
    await sendStudentCode(email, new URL(request.url).origin);
    return json({ ok: true });
  } catch (err) {
    console.error('Could not send a student code', err);
    return json({ error: 'We could not send your code. Try again later, or email support@hackabacus.com.' }, 503);
  }
}
