import { countUpdateEmails, sendSampleUpdateEmail, sendUpdateEmails } from '../_lib/email.js';
import { isCronRequest, json } from '../_lib/http.js';
import { setupDatabase } from '../_lib/import.js';

const MAX_CUSTOMERS_PER_RUN = 50; // Resend's free plan allows 100 emails a day

// Asks existing customers to install the version that works after Lemon Squeezy, with their key.
// Runs daily, but UPDATE_EMAIL decides what it does:
//   not set  counts who would be emailed, sends nothing
//   test     sends one sample to our own address
//   send     emails every customer who has not had it yet
export async function GET(request) {
  if (!isCronRequest(request)) return json({ error: 'Not allowed.' }, 401);

  const mode = process.env.UPDATE_EMAIL || 'preview';
  try {
    await setupDatabase();
    let result = {};
    if (mode === 'test') {
      await sendSampleUpdateEmail();
      result = { sampleSent: true };
    } else if (mode === 'send') {
      if (!process.env.RESEND_API_KEY) throw new Error('RESEND_API_KEY is not set');
      result = await sendUpdateEmails(MAX_CUSTOMERS_PER_RUN);
    }
    // Totals only: customer details must not end up in the logs.
    const summary = { mode, ...result, ...(await countUpdateEmails()) };
    console.log('Update email', JSON.stringify(summary));
    return json(summary);
  } catch (err) {
    console.error('Update email failed', err);
    return json({ error: 'The update email failed. See the function log.' }, 500);
  }
}
