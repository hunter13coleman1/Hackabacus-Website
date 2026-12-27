// Creates the Hackabacus products, prices and student coupon in Stripe. Safe to run repeatedly.
// Usage: STRIPE_SECRET_KEY=sk_test_... npm run stripe:setup
import { PLANS, STUDENT_COUPON, isIndividual, lookupKey } from '../api/_lib/plans.js';
import { getStripe } from '../api/_lib/stripe.js';

const DOWNLOADABLE_SOFTWARE_BUSINESS = 'txcd_10202003'; // eligible for Managed Payments

const stripe = getStripe();
const individualProducts = [];
for (const [id, plan] of Object.entries(PLANS)) {
  const lookup_key = lookupKey(id);
  const found = await stripe.prices.list({ lookup_keys: [lookup_key], limit: 1 });
  if (found.data.length) {
    const same = found.data[0].unit_amount === plan.amount;
    console.log(`${same ? 'exists ' : 'PRICE DIFFERS'} ${lookup_key}`);
    if (isIndividual(id)) individualProducts.push(found.data[0].product);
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
} else {
  await stripe.coupons.create({ ...STUDENT_COUPON, applies_to: { products: individualProducts } });
  console.log(`created ${STUDENT_COUPON.id}`);
}
