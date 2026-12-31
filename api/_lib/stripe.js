import Stripe from 'stripe';
import { query } from './db.js';
import { sendLicenseEmail } from './email.js';
import { newLicenseKey, saveLocation } from './licenses.js';
import { getPlan, isIndividual, lookupKey } from './plans.js';

let client;
export function getStripe() {
  if (!client) {
    if (!process.env.STRIPE_SECRET_KEY) throw new Error('STRIPE_SECRET_KEY is not set');
    client = new Stripe(process.env.STRIPE_SECRET_KEY);
  }
  return client;
}
export const setStripeForTests = (fake) => { client = fake; };

/** Stripe checkout goes live only when CHECKOUT_PROVIDER=stripe is set in Vercel. */
export const checkoutProvider = () => (process.env.CHECKOUT_PROVIDER === 'stripe' ? 'stripe' : 'lemonsqueezy');

/** Returns null if a code was given but can't be used, so nobody lands on an unexpected full price. */
export async function createCheckout(planId, requestedSeats, siteUrl, code) {
  const plan = getPlan(planId);
  const quantity = plan.minSeats
    ? Math.min(Math.max(Number.parseInt(requestedSeats, 10) || plan.minSeats, plan.minSeats), plan.maxSeats)
    : 1;

  const prices = await getStripe().prices.list({ lookup_keys: [lookupKey(planId)], active: true, limit: 1 });
  if (!prices.data.length) throw new Error(`No active Stripe price with lookup key ${lookupKey(planId)}`);

  let discount;
  if (code) {
    const { data: [promo] } = isIndividual(planId)
      ? await getStripe().promotionCodes.list({ code, active: true, limit: 1 })
      : { data: [] };
    if (!promo) return null;
    discount = { discounts: [{ promotion_code: promo.id }] };
  }

  const metadata = { plan: planId };
  const session = await getStripe().checkout.sessions.create({
    mode: plan.interval ? 'subscription' : 'payment',
    line_items: [{ price: prices.data[0].id, quantity }],
    managed_payments: { enabled: true },
    ...(discount ?? { allow_promotion_codes: true }), // Stripe accepts one or the other
    metadata,
    ...(plan.interval && { subscription_data: { metadata, trial_period_days: plan.trialDays } }),
    success_url: `${siteUrl}/welcome?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${siteUrl}/#pricing`,
  });
  return session.url;
}

/**
 * Create the license for a finished checkout. Runs from both the webhook and the welcome page,
 * in any order and any number of times: the session ID makes it idempotent.
 */
export async function fulfillCheckout(sessionId) {
  const existing = await licenseForSession(sessionId);
  if (existing) return existing;

  const session = await getStripe().checkout.sessions.retrieve(sessionId, { expand: ['line_items'] });
  const plan = getPlan(session.metadata?.plan);
  if (!plan || session.status !== 'complete' || session.payment_status === 'unpaid') return null;

  const quantity = session.line_items?.data?.[0]?.quantity ?? 1;
  await query(
    `insert into licenses (key, source, plan, activation_limit, customer_name, customer_email, stripe_customer_id,
                           stripe_subscription_id, stripe_payment_intent_id, stripe_checkout_session_id)
     values ($1, 'stripe', $2, $3, $4, $5, $6, $7, $8, $9)
     on conflict do nothing`,
    [newLicenseKey(), session.metadata.plan, plan.activations * quantity,
      session.customer_details?.name ?? null, session.customer_details?.email ?? null,
      idOf(session.customer), idOf(session.subscription), idOf(session.payment_intent), session.id]);
  const license = await licenseForSession(sessionId);

  // Never let a missing location cost a buyer their key.
  const { city, state, country } = session.customer_details?.address ?? {};
  await saveLocation(license.key, { city, region: state, country })
    .catch((err) => console.error('Customer location not saved', err.message));
  return license;
}

const licenseForSession = async (sessionId) =>
  (await query('select * from licenses where stripe_checkout_session_id = $1', [sessionId])).rows[0] ?? null;

/** Email the key exactly once. If sending fails, the claim is released so Stripe's retry sends it. */
export async function emailLicenseOnce(license) {
  const { rowCount } = await query(
    'update licenses set key_emailed_at = now() where id = $1 and key_emailed_at is null', [license.id]);
  if (!rowCount) return;
  try {
    await sendLicenseEmail(license);
  } catch (err) {
    await query('update licenses set key_emailed_at = null where id = $1', [license.id]);
    throw err;
  }
}

/** Events can arrive late or out of order, so always act on the subscription's current state. */
export async function syncSubscription(subscriptionId) {
  const sub = await getStripe().subscriptions.retrieve(subscriptionId);
  // past_due stays active while Stripe retries the card.
  const status = ['active', 'trialing', 'past_due'].includes(sub.status) ? 'active' : 'expired';
  const { rows } = await query(
    `update licenses set status = $2, updated_at = now()
      where stripe_subscription_id = $1 and source = 'stripe' and status <> 'disabled' returning *`,
    [sub.id, status]);

  // Seat changes. Subscriptions migrated from Lemon Squeezy have no plan and keep their imported limit.
  const plan = getPlan(rows[0]?.plan);
  const quantity = sub.items?.data?.[0]?.quantity;
  if (plan && quantity) {
    await query('update licenses set activation_limit = $2 where id = $1', [rows[0].id, plan.activations * quantity]);
  }
}

/** A fully refunded one-time purchase loses its license. Subscriptions are handled by syncSubscription. */
export async function handleRefund(charge) {
  if (!charge.refunded || !charge.payment_intent) return;
  await query(
    `update licenses set status = 'disabled', updated_at = now()
      where stripe_payment_intent_id = $1 and source = 'stripe'`,
    [idOf(charge.payment_intent)]);
}

const idOf = (ref) => (ref && typeof ref === 'object' ? ref.id : ref) || null;
