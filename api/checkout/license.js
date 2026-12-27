import { json } from '../_lib/http.js';
import { fulfillCheckout } from '../_lib/stripe.js';

// The welcome page exchanges its Stripe session ID (long, random, known only to the buyer) for the key.
export async function GET(request) {
  const sessionId = new URL(request.url).searchParams.get('session_id') ?? '';
  if (!/^cs_[A-Za-z0-9_]{10,250}$/.test(sessionId)) return json({ error: 'Invalid session.' }, 400);
  try {
    const license = await fulfillCheckout(sessionId);
    return license ? json({ license_key: license.key }) : json({ pending: true }, 202);
  } catch (err) {
    console.error('Could not load license for checkout', err);
    return json({ error: 'Could not load your license.' }, 500);
  }
}
