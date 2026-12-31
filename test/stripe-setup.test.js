import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { PLANS, STUDENT_COUPON, isIndividual, lookupKey } from '../api/_lib/plans.js';
import { setStripeForTests } from '../api/_lib/stripe.js';

let prices, coupons, log;

function fakeStripe() {
  return {
    prices: {
      list: ({ lookup_keys }) => (lookup_keys
        ? Promise.resolve({ data: prices.filter((price) => lookup_keys.includes(price.lookup_key)) })
        : { autoPagingToArray: async () => prices }),
      update: async (id, values) => Object.assign(prices.find((price) => price.id === id), values),
      create: async ({ product_data, recurring, ...values }) => {
        const price = { id: `new_${prices.length}`, product: `prod_${prices.length}`, recurring: recurring ?? null, ...values };
        prices.push(price);
        return price;
      },
    },
    coupons: {
      retrieve: async (id) => coupons.find((coupon) => coupon.id === id)
        ?? Promise.reject(Object.assign(new Error('missing'), { code: 'resource_missing' })),
      create: async (coupon) => coupons.push(coupon),
    },
  };
}

/** A price as Lemon Squeezy's migration copies it: team plans become volume tiers. */
function copiedPrice(id) {
  const plan = PLANS[id];
  return {
    id: `price_${id}`,
    currency: 'usd',
    lookup_key: null,
    recurring: plan.interval && { interval: plan.interval, interval_count: 1 },
    product: { id: `ls-${id}`, name: plan.name, metadata: { ls_variant_id: '1' } },
    ...(plan.minSeats
      ? {
        billing_scheme: 'tiered', tiers_mode: 'volume', unit_amount: null,
        tiers: [{ up_to: plan.minSeats - 1, unit_amount: 1 }, { up_to: plan.maxSeats, unit_amount: plan.amount }, { up_to: null, unit_amount: 500000 }],
      }
      : { billing_scheme: 'per_unit', unit_amount: plan.amount }),
  };
}

let run = 0;
async function setupStripe(t) {
  log = [];
  t.mock.method(console, 'log', (line) => log.push(line));
  await import(`../scripts/stripe-setup.mjs?run=${run++}`);
  t.mock.restoreAll();
  const failed = process.exitCode === 1;
  process.exitCode = undefined; // or the test run itself would fail
  return { failed };
}

beforeEach(() => {
  prices = [];
  coupons = [];
  setStripeForTests(fakeStripe());
});

test('uses the products Lemon Squeezy copied instead of creating new ones', async (t) => {
  prices = Object.keys(PLANS).map(copiedPrice);
  assert.equal((await setupStripe(t)).failed, false);
  assert.equal(prices.length, 5);
  for (const id of Object.keys(PLANS)) {
    assert.equal(prices.find((price) => price.id === `price_${id}`).lookup_key, lookupKey(id));
  }
  assert.deepEqual(coupons[0].applies_to.products, Object.keys(PLANS).filter(isIndividual).map((id) => `ls-${id}`));

  await setupStripe(t);
  assert.ok(log.every((line) => line.startsWith('exists ')), log.join('\n'));
});

test('creates everything in an account with no copied products', async (t) => {
  await setupStripe(t);
  assert.deepEqual(prices.map((price) => price.lookup_key), Object.keys(PLANS).map(lookupKey));
  assert.equal(coupons[0].id, STUDENT_COUPON.id);
});

test('stops at a copied price that does not match the website', async (t) => {
  prices = Object.keys(PLANS).map(copiedPrice);
  prices.find((price) => price.id === 'price_individual-monthly').unit_amount = 999;
  prices.find((price) => price.id === 'price_team-annual').tiers[1].unit_amount = 999;
  assert.equal((await setupStripe(t)).failed, true);
  assert.equal(log.filter((line) => line.startsWith('CHECK BY HAND')).length, 2);
  assert.equal(prices.length, 5, 'no duplicate price');
  assert.equal(coupons.length, 0, 'the coupon would miss a plan');
});
