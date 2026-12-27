// Creates the Hackabacus products and prices in Stripe. Safe to run repeatedly.
// Usage: STRIPE_SECRET_KEY=sk_test_... npm run stripe:setup
import { PLANS, lookupKey } from '../api/_lib/plans.js';
import { getStripe } from '../api/_lib/stripe.js';

const DOWNLOADABLE_SOFTWARE_BUSINESS = 'txcd_10202003'; // eligible for Managed Payments

const stripe = getStripe();
for (const [id, plan] of Object.entries(PLANS)) {
  const lookup_key = lookupKey(id);
  const found = await stripe.prices.list({ lookup_keys: [lookup_key], limit: 1 });
  if (found.data.length) {
    const same = found.data[0].unit_amount === plan.amount;
    console.log(`${same ? 'exists ' : 'PRICE DIFFERS'} ${lookup_key}`);
    continue;
  }
  await stripe.prices.create({
    lookup_key,
    currency: 'usd',
    unit_amount: plan.amount,
    tax_behavior: 'exclusive',
    ...(plan.interval && { recurring: { interval: plan.interval } }),
    product_data: { name: plan.name, tax_code: DOWNLOADABLE_SOFTWARE_BUSINESS },
  });
  console.log(`created ${lookup_key}`);
}
