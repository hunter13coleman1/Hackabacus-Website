import { json } from '../_lib/http.js';
import { verifySignature } from '../_lib/lemonsqueezy.js';
import { linkMigratedSubscription } from '../_lib/licenses.js';

// Only subscription_migrated matters: it says which Stripe subscription replaced which
// Lemon Squeezy one. Everything else is covered by the import script.
export async function POST(request) {
  const raw = await request.text();
  if (!verifySignature(raw, request.headers.get('x-signature'), process.env.LEMONSQUEEZY_WEBHOOK_SECRET)) {
    return json({ error: 'Invalid signature.' }, 401);
  }

  const { meta, data } = JSON.parse(raw);
  if (meta?.event_name !== 'subscription_migrated') return json({ received: true });

  // The docs say meta.migration carries the Stripe IDs but not the field names, so go by prefix.
  const ids = Object.values(meta.migration ?? {}).filter((v) => typeof v === 'string');
  const stripeSubscriptionId = ids.find((v) => v.startsWith('sub_'));
  const stripeCustomerId = ids.find((v) => v.startsWith('cus_')) ?? null;

  try {
    const license = stripeSubscriptionId && await linkMigratedSubscription({
      lsSubscriptionId: Number(data.id),
      lsOrderId: Number(data.attributes?.order_id) || null,
      stripeSubscriptionId,
      stripeCustomerId,
    });
    if (license) return json({ received: true });
    console.error(`Lemon Squeezy subscription ${data.id} moved to ${stripeSubscriptionId} but matched no license. ` +
      'Run "npm run licenses -- link <key> <sub_id>".');
  } catch (err) {
    console.error(`Linking Lemon Squeezy subscription ${data.id} failed`, err);
  }
  return json({ error: 'Could not link this subscription.' }, 500);
}
