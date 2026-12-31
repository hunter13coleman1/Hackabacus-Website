import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import Stripe from 'stripe';
import { addLicense, getLicense, lemonSqueezyLive, outside, post, query, setup } from './helpers.js';
import { setStripeForTests } from '../api/_lib/stripe.js';
import { GET as checkout } from '../api/checkout/index.js';
import { GET as checkoutLicense } from '../api/checkout/license.js';
import { GET as cron } from '../api/cron/import-lemonsqueezy.js';
import { POST as validate } from '../api/licenses/validate.js';
import { POST as lsWebhook } from '../api/webhooks/lemonsqueezy.js';
import { POST as stripeWebhook } from '../api/webhooks/stripe.js';
import { runImport } from '../api/_lib/import.js';
import { run as admin } from '../scripts/licenses.mjs';

setup();
const KEY = 'AAAAAAAA-0000-4000-8000-000000000001';
const SESSION = 'cs_test_a1b2c3d4e5f6g7h8';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
process.env.LEMONSQUEEZY_WEBHOOK_SECRET = 'ls_secret';
process.env.RESEND_API_KEY = 're_test';

const real = new Stripe('sk_test_x');
function fakeStripe({ session, subscription } = {}) {
  const created = [];
  setStripeForTests({
    webhooks: real.webhooks,
    prices: { list: async ({ lookup_keys }) => ({ data: [{ id: `price_${lookup_keys[0]}` }] }) },
    checkout: { sessions: {
      create: async (p) => { created.push(p); return { url: 'https://checkout.stripe.com/c/x' }; },
      retrieve: async () => ({
        id: SESSION, status: 'complete', payment_status: 'no_payment_required', metadata: { plan: 'individual-annual' },
        customer: 'cus_1', subscription: 'sub_1', payment_intent: null,
        customer_details: { name: 'New Buyer', email: 'new@example.com', address: { city: 'Austin', state: 'TX', country: 'US' } }, line_items: { data: [{ quantity: 1 }] }, ...session }),
    } },
    subscriptions: { retrieve: async (id) => ({ id, status: 'active', items: { data: [{ quantity: 1 }] }, ...subscription }) },
  });
  return created;
}

async function sendStripe(type, object) {
  const payload = JSON.stringify({ id: 'evt_1', object: 'event', type, data: { object } });
  const signature = real.webhooks.generateTestHeaderString({ payload, secret: 'whsec_test' });
  return (await stripeWebhook(new Request('https://x/api', { method: 'POST', body: payload, headers: { 'stripe-signature': signature } }))).status;
}

const sendLs = async (payload, secret = 'ls_secret') => {
  const raw = JSON.stringify(payload);
  const sig = createHmac('sha256', secret).update(raw).digest('hex');
  return (await lsWebhook(new Request('https://x/api', { method: 'POST', body: raw, headers: { 'x-signature': sig } }))).status;
};

test('buttons stay on Lemon Squeezy until the switch is flipped', async () => {
  delete process.env.CHECKOUT_PROVIDER;
  assert.deepEqual(await (await checkout(new Request('https://x/api/checkout'))).json(), { provider: 'lemonsqueezy' });
  assert.equal((await checkout(new Request('https://x/api/checkout?plan=individual-annual'))).headers.get('location'), 'https://x/#pricing');
});

test('checkout uses Managed Payments, starts the trial and clamps team seats', async () => {
  process.env.CHECKOUT_PROVIDER = 'stripe';
  const created = fakeStripe();
  const res = await checkout(new Request('https://x/api/checkout?plan=team-annual&seats=999'));
  assert.equal(res.headers.get('location'), 'https://checkout.stripe.com/c/x');
  assert.equal(created[0].managed_payments.enabled, true);
  assert.equal(created[0].line_items[0].quantity, 25);
  assert.equal(created[0].subscription_data.trial_period_days, 7);
  await checkout(new Request('https://x/api/checkout?plan=individual-perpetual'));
  assert.equal(created[1].mode, 'payment');
  assert.equal('subscription_data' in created[1], false);
  assert.equal((await checkout(new Request('https://x/api/checkout?plan=constructor'))).status, 400);
});

test('a purchase makes one license and one email, however often Stripe repeats itself', async () => {
  fakeStripe();
  outside.handler = () => Response.json({ id: 'email_1' });
  const statuses = await Promise.all([1, 2, 3].map(() => sendStripe('checkout.session.completed', { id: SESSION })));
  assert.deepEqual(statuses, [200, 200, 200]);
  const { rows } = await query('select * from licenses');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].activation_limit, 2);
  assert.equal(outside.calls.length, 1);
  assert.deepEqual([rows[0].customer_city, rows[0].customer_region, rows[0].customer_country], ['Austin', 'TX', 'US']);
  const page = await (await checkoutLicense(new Request(`https://x/api?session_id=${SESSION}`))).json();
  assert.equal(page.license_key, rows[0].key);
});

test('a purchase still gets its key when the location cannot be saved', async () => {
  fakeStripe();
  outside.handler = () => Response.json({ id: 'email_1' });
  await query('alter table licenses rename column customer_city to missing');
  try {
    assert.equal(await sendStripe('checkout.session.completed', { id: SESSION }), 200);
  } finally {
    await query('alter table licenses rename column missing to customer_city');
  }
  assert.equal((await query('select 1 from licenses')).rowCount, 1);
  assert.equal(outside.calls.length, 1);
});

test('a failed email is retried on the next webhook delivery', async () => {
  fakeStripe();
  outside.handler = () => new Response('down', { status: 500 });
  assert.equal(await sendStripe('checkout.session.completed', { id: SESSION }), 500);
  outside.handler = () => Response.json({ id: 'email_1' });
  assert.equal(await sendStripe('checkout.session.completed', { id: SESSION }), 200);
  assert.equal(outside.calls.length, 2);
});

test('unpaid or unfinished checkouts get nothing', async () => {
  fakeStripe({ session: { payment_status: 'unpaid' } });
  assert.equal((await checkoutLicense(new Request(`https://x/api?session_id=${SESSION}`))).status, 202);
  assert.equal((await query('select 1 from licenses')).rowCount, 0);
});

test('cancelling ends the license, a failed card does not, and a refund disables a perpetual one', async () => {
  await addLicense({ source: 'stripe', plan: 'individual-annual', stripe_subscription_id: 'sub_1' });
  fakeStripe({ subscription: { status: 'past_due' } });
  await sendStripe('customer.subscription.updated', { id: 'sub_1' });
  assert.equal((await getLicense(KEY)).status, 'active');
  fakeStripe({ subscription: { status: 'canceled' } });
  await sendStripe('customer.subscription.deleted', { id: 'sub_1' });
  assert.equal((await getLicense(KEY)).status, 'expired');
  await query("update licenses set stripe_subscription_id = null, stripe_payment_intent_id = 'pi_1', status = 'active'");
  await sendStripe('charge.refunded', { id: 'ch_1', refunded: false, payment_intent: 'pi_1' });
  assert.equal((await getLicense(KEY)).status, 'active');
  await sendStripe('charge.refunded', { id: 'ch_1', refunded: true, payment_intent: 'pi_1' });
  assert.equal((await getLicense(KEY)).status, 'disabled');
});

test('forged webhooks are rejected', async () => {
  fakeStripe();
  const forged = new Request('https://x/api', { method: 'POST', body: '{}', headers: { 'stripe-signature': 't=1,v1=00' } });
  assert.equal((await stripeWebhook(forged)).status, 400);
  assert.equal(await sendLs({ meta: { event_name: 'subscription_migrated' } }, 'wrong'), 401);
});

test('a migrated subscription follows Stripe even if Lemon Squeezy then reports it expired', async () => {
  lemonSqueezyLive();
  await addLicense({ ls_subscription_id: 55, expires_at: new Date(Date.now() - 1000) });
  const event = { meta: { event_name: 'subscription_migrated', migration: { any_name: 'sub_9', other: 'cus_9' } }, data: { id: '55', attributes: { order_id: 7 } } };
  assert.equal(await sendLs(event), 200);
  assert.equal((await post(validate, { license_key: KEY })).body.valid, true);
  assert.equal(outside.calls.length, 0);
  assert.equal((await getLicense(KEY)).stripe_subscription_id, 'sub_9');
  assert.equal(await sendLs({ ...event, data: { id: '404', attributes: { order_id: 404 } } }), 500);
});

test('import previews, saves, can be repeated, and leaves migrated licenses alone', async () => {
  const future = '2027-08-10T14:50:39.000000Z';
  const OTHER = 'BBBBBBBB-0000-4000-8000-000000000002';
  const lk = (id, key, order_id) => ({ id, attributes: { key, order_id, customer_id: Number(id), product_id: 9, user_name: 'A', user_email: 'a@example.com', activation_limit: 2, status: 'active', disabled: false, expires_at: null, created_at: '2026-08-10T00:00:00Z' } });
  const data = {
    'license-keys': [[lk('1', KEY, 7)], [lk('2', OTHER, 8)]], // two pages
    'license-key-instances': [[{ id: '1', attributes: { license_key_id: 1, identifier: 'machine-1', name: 'PC', created_at: future } }]],
    subscriptions: [[{ id: '55', attributes: { order_id: 7, status: 'active', renews_at: future, ends_at: null } }]],
    orders: [[{ id: '7', attributes: { first_order_item: { product_name: 'Hackabacus', variant_name: 'Monthly' } } }]],
    customers: [[{ id: '1', attributes: { city: 'Austin', region: 'TX', country: 'US' } }, { id: '2', attributes: { city: null, region: null, country: 'GB' } }]],
  };
  outside.handler = (url) => {
    const { pathname, searchParams } = new URL(url);
    const page = Number(searchParams.get('p') ?? 0);
    const pages = data[pathname.split('/').pop()];
    return Response.json({ data: pages[page], links: page + 1 < pages.length ? { next: `https://api.lemonsqueezy.com${pathname}?p=${page + 1}` } : {} });
  };
  assert.equal((await runImport({ apply: false })).length, 2);
  assert.equal((await query('select 1 from licenses')).rowCount, 0);
  await runImport({ apply: true });
  await runImport({ apply: true });
  assert.equal((await query('select 1 from licenses')).rowCount, 2);
  const sub = await getLicense(KEY);
  assert.equal(sub.ls_subscription_id, 55);
  assert.equal(sub.expires_at.toISOString().slice(0, 10), '2027-08-24');
  assert.equal((await getLicense(OTHER)).expires_at, null);
  assert.equal((await post(validate, { license_key: KEY, instance_id: 'machine-1' })).body.valid, true);

  const location = async (key) => {
    const l = await getLicense(key);
    return [l.customer_city, l.customer_region, l.customer_country];
  };
  assert.deepEqual(await location(KEY), ['Austin', 'TX', 'US']);
  assert.deepEqual(await location(OTHER), [null, null, 'GB']);
  delete data.customers; // customer list unavailable: licenses still import and locations stay
  assert.equal((await runImport({ apply: true })).filter((r) => r.result === 'saved').length, 2);
  assert.deepEqual(await location(KEY), ['Austin', 'TX', 'US']);

  await admin(['link', KEY, 'sub_77']);
  assert.match((await runImport({ apply: true }))[0].result, /kept/);
  assert.equal((await getLicense(KEY)).source, 'stripe');
});

test('the daily import sets up the tables, reports totals only, and stops at the shutdown', async () => {
  const run = async (secret) => {
    const res = await cron(new Request('https://www.hackabacus.com/api/cron/import-lemonsqueezy', { headers: secret ? { authorization: `Bearer ${secret}` } : {} }));
    return { status: res.status, body: await res.json() };
  };
  let machines = [{ id: '1', attributes: { license_key_id: 1, identifier: 'machine-1', name: 'PC', created_at: '2026-08-10T00:00:00Z' } }];
  outside.handler = (url) => {
    const kind = new URL(url).pathname.split('/').pop();
    const data = {
      'license-keys': [{ id: '1', attributes: { key: KEY, order_id: 7, product_id: 9, user_name: 'A', user_email: 'a@example.com', activation_limit: 2, status: 'active', disabled: false, expires_at: null, created_at: '2026-08-10T00:00:00Z' } }],
      'license-key-instances': machines,
      orders: [{ id: '7', attributes: { first_order_item: { product_name: 'Hackabacus', variant_name: 'Annual' } } }],
    }[kind] ?? [];
    return Response.json({ data, links: {} });
  };
  const saved = { ...process.env };
  try {
    delete process.env.CRON_SECRET;
    assert.equal((await run('undefined')).status, 401);
    process.env.CRON_SECRET = 'a-long-random-secret';
    assert.equal((await run()).status, 401);
    assert.equal((await run('wrong')).status, 401);
    assert.ok((await run('a-long-random-secret')).body.skipped); // after the shutdown
    lemonSqueezyLive();
    delete process.env.LEMONSQUEEZY_API_KEY;
    assert.deepEqual((await run('a-long-random-secret')).body.missing, ['LEMONSQUEEZY_API_KEY']);
    assert.equal(outside.calls.length, 0);

    process.env.LEMONSQUEEZY_API_KEY = 'test';
    await query('drop table activations, licenses');
    const { status, body } = await run('a-long-random-secret');
    assert.equal(status, 200);
    assert.deepEqual(body, { licenses: 1, saved: 1, withLocation: 0, machines: 1, computersAllowed: { 'Hackabacus / Annual': { 2: 1 } } });

    machines = []; // Lemon Squeezy half broken: nobody may lose their activation
    assert.equal((await run('a-long-random-secret')).status, 500);
    assert.equal((await query('select 1 from activations where deactivated_at is null')).rowCount, 1);
  } finally {
    for (const k of ['CRON_SECRET', 'LEMONSQUEEZY_API_KEY']) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
  }
});

test('admin commands issue, extend and disable licenses', async () => {
  const [lic] = await admin(['issue', '--email', 'comp@example.com', '--plan', 'individual-annual', '--expires', '2020-01-01']);
  assert.equal((await post(validate, { license_key: lic.key })).body.valid, false);
  await admin(['extend', lic.key, 'never']);
  assert.equal((await post(validate, { license_key: lic.key })).body.valid, true);
  await admin(['disable', lic.key]);
  assert.equal((await post(validate, { license_key: lic.key })).body.valid, false);
  assert.equal((await admin(['find', 'COMP@example.com'])).length, 1);
});
