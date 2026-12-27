import { json } from '../_lib/http.js';
import { emailLicenseOnce, fulfillCheckout, getStripe, handleRefund, syncSubscription } from '../_lib/stripe.js';

export async function POST(request) {
  let event;
  try {
    event = getStripe().webhooks.constructEvent(
      await request.text(), request.headers.get('stripe-signature'), process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Rejected Stripe webhook', err.message);
    return json({ error: 'Invalid signature.' }, 400);
  }

  try {
    const object = event.data.object;
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const license = await fulfillCheckout(object.id);
        if (license) await emailLicenseOnce(license);
        break;
      }
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
      case 'customer.subscription.paused':
      case 'customer.subscription.resumed':
        await syncSubscription(object.id);
        break;
      case 'charge.refunded':
        await handleRefund(object);
        break;
    }
    return json({ received: true });
  } catch (err) {
    // A 500 makes Stripe retry for up to three days.
    console.error(`Stripe webhook ${event.type} ${event.id} failed`, err);
    return json({ error: 'Processing failed.' }, 500);
  }
}
