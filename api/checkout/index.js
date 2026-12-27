import { json } from '../_lib/http.js';
import { getPlan } from '../_lib/plans.js';
import { checkoutProvider, createCheckout } from '../_lib/stripe.js';

// GET /api/checkout                     -> which provider the pricing buttons should use
// GET /api/checkout?plan=&seats=&code=  -> redirect to Stripe Checkout, with the promotion code applied
export async function GET(request) {
  const url = new URL(request.url);
  const planId = url.searchParams.get('plan');

  if (!planId) return json({ provider: checkoutProvider() });
  if (!getPlan(planId)) return json({ error: 'Unknown plan.' }, 400);
  if (checkoutProvider() !== 'stripe') return Response.redirect(`${url.origin}/#pricing`, 303);

  try {
    const target = await createCheckout(planId, url.searchParams.get('seats'), url.origin, url.searchParams.get('code'));
    return Response.redirect(target ?? `${url.origin}/students?code=unavailable#claim`, 303);
  } catch (err) {
    console.error('Could not start checkout', err);
    return new Response('Checkout is temporarily unavailable. Please email hunter@hackabacus.com.', { status: 503 });
  }
}
