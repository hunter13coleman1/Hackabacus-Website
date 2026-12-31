// Sets up the Hackabacus products, prices and student coupon in Stripe. Safe to run repeatedly.
// Uses the products Lemon Squeezy's migration copied into the account, and creates any that are missing.
// Usage: STRIPE_SECRET_KEY=sk_test_... npm run stripe:setup
import { PLANS, STUDENT_COUPON, isIndividual, lookupKey } from '../api/_lib/plans.js';
import { getStripe } from '../api/_lib/stripe.js';

const DOWNLOADABLE_SOFTWARE_BUSINESS = 'txcd_10202003'; // eligible for Managed Payments

const stripe = getStripe();
const individualProducts = [];
const copiedPrices = (await stripe.prices.list({
  active: true, limit: 100, expand: ['data.product', 'data.tiers'],
}).autoPagingToArray({ limit: 1000 })).filter((price) => price.product.metadata?.ls_variant_id);

/** What one unit costs at a seat count. Lemon Squeezy's team plans are copied as volume tiers. */
function unitAmount(price, seats) {
  if (price.billing_scheme !== 'tiered') return price.unit_amount;
  const tier = price.tiers?.find(({ up_to }) => up_to === null || seats <= up_to);
  return price.tiers_mode === 'volume' && tier && !tier.flat_amount ? tier.unit_amount : null;
}
const matchesPlan = (price, plan) => price.currency === 'usd'
  && (price.recurring?.interval ?? null) === plan.interval
  && (price.recurring?.interval_count ?? 1) === 1
  && [plan.minSeats ?? 1, plan.maxSeats ?? 1].every((seats) => unitAmount(price, seats) === plan.amount);

for (const [id, plan] of Object.entries(PLANS)) {
  const lookup_key = lookupKey(id);
  const found = await stripe.prices.list({ lookup_keys: [lookup_key], limit: 1, expand: ['data.tiers'] });
  if (found.data.length) {
    console.log(`${matchesPlan(found.data[0], plan) ? 'exists ' : 'PRICE DIFFERS'} ${lookup_key}`);
    if (isIndividual(id)) individualProducts.push(found.data[0].product);
    continue;
  }
  const copied = copiedPrices.filter((price) => price.product.name === plan.name);
  if (copied.length) {
    const matches = copied.filter((price) => matchesPlan(price, plan));
    if (matches.length !== 1) {
      console.log(`CHECK BY HAND ${lookup_key}: ${matches.length} of ${copied.length} copied prices match`);
      process.exitCode = 1;
      continue;
    }
    await stripe.prices.update(matches[0].id, { lookup_key });
    if (isIndividual(id)) individualProducts.push(matches[0].product.id);
    console.log(`linked  ${lookup_key}`);
    continue;
  }
  const created = await stripe.prices.create({
    lookup_key,
    currency: 'usd',
    unit_amount: plan.amount,
    tax_behavior: 'exclusive',
    ...(plan.interval && { recurring: { interval: plan.interval } }),
    product_data: { name: plan.name, tax_code: DOWNLOADABLE_SOFTWARE_BUSINESS },
  });
  if (isIndividual(id)) individualProducts.push(created.product);
  console.log(`created ${lookup_key}`);
}

const coupon = await stripe.coupons.retrieve(STUDENT_COUPON.id).catch((err) => {
  if (err.code === 'resource_missing') return null;
  throw err;
});
if (coupon) {
  console.log(`${coupon.percent_off === STUDENT_COUPON.percent_off ? 'exists ' : 'DISCOUNT DIFFERS'} ${STUDENT_COUPON.id}`);
} else if (process.exitCode) {
  console.log(`skipped ${STUDENT_COUPON.id}: fix the prices above first`);
} else {
  await stripe.coupons.create({ ...STUDENT_COUPON, applies_to: { products: individualProducts } });
  console.log(`created ${STUDENT_COUPON.id}`);
}
