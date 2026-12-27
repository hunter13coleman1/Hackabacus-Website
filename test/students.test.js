import assert from 'node:assert/strict';
import { test } from 'node:test';
import { outside, query, setup } from './helpers.js';
import { setStripeForTests } from '../api/_lib/stripe.js';
import { studentEmail } from '../api/_lib/students.js';
import { GET as checkout } from '../api/checkout/index.js';
import { POST as students } from '../api/students/index.js';

setup();
process.env.RESEND_API_KEY = 're_test';

/** Enough of Stripe to create, find and use up promotion codes. */
function fakeStripe() {
  const state = { codes: [], sessions: [] };
  setStripeForTests({
    promotionCodes: {
      list: async ({ code, active }) => ({ data: state.codes.filter((c) => c.code === code && (active === undefined || c.active === active)) }),
      create: async (p) => { state.codes.push({ id: `promo_${state.codes.length + 1}`, active: true, ...p }); },
    },
    prices: { list: async ({ lookup_keys }) => ({ data: [{ id: `price_${lookup_keys[0]}` }] }) },
    checkout: { sessions: { create: async (p) => { state.sessions.push(p); return { url: 'https://checkout.stripe.com/c/x' }; } } },
  });
  process.env.CHECKOUT_PROVIDER = 'stripe';
  outside.handler = () => Response.json({ id: 'email_1' });
  return state;
}

const ask = (email) => students(new Request('https://x/api/students', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }),
}));
const sent = () => outside.calls.map((c) => JSON.parse(c.body));
const later = () => query("update student_codes set last_sent_at = now() - interval '11 minutes'");
const buy = (plan, code) => checkout(new Request(`https://x/api/checkout?plan=${plan}&code=${code}`));

test('only .edu addresses qualify, and +tags do not make a second student', () => {
  assert.equal(studentEmail(' Jo.Lee+excel@Stern.NYU.edu '), 'jo.lee@stern.nyu.edu');
  for (const bad of ['jo@gmail.com', 'jo@nyu.edu.co', 'jo@fakeedu', 'jo@.edu', 'a@b.edu,c@d.edu', 'a@b.edu\nBcc: c@d.edu', '@nyu.edu', '', null, { a: 1 }]) {
    assert.equal(studentEmail(bad), null, JSON.stringify(bad));
  }
});

test('a student gets one single-use code by email, with links that apply it', async () => {
  const stripe = fakeStripe();
  assert.deepEqual(await (await ask('jo@nyu.edu')).json(), { ok: true });
  assert.equal(stripe.codes.length, 1);
  assert.equal(stripe.codes[0].max_redemptions, 1);
  assert.deepEqual(stripe.codes[0].promotion, { type: 'coupon', coupon: 'student-50' });
  const [email] = sent();
  assert.deepEqual(email.to, ['jo@nyu.edu']);
  assert.match(email.text, new RegExp(`plan=individual-annual&code=${stripe.codes[0].code}`));

  await buy('individual-annual', stripe.codes[0].code);
  assert.deepEqual(stripe.sessions[0].discounts, [{ promotion_code: 'promo_1' }]);
  assert.equal('allow_promotion_codes' in stripe.sessions[0], false);
  assert.equal(stripe.sessions[0].subscription_data.trial_period_days, 7);
});

test('repeat requests never make a second code or flood an inbox', async () => {
  const stripe = fakeStripe();
  await Promise.all([ask('jo@nyu.edu'), ask('JO@nyu.edu'), ask('jo+2@nyu.edu')]);
  assert.equal(sent().length, 1);
  for (let i = 0; i < 8; i++) { await later(); await ask('jo@nyu.edu'); }
  assert.equal(sent().length, 5);
  assert.equal(stripe.codes.length, 1);
});

test('a used code is not sent again, and the reply does not reveal that', async () => {
  const stripe = fakeStripe();
  await ask('jo@nyu.edu');
  stripe.codes[0].active = false;
  await later();
  const res = await ask('jo@nyu.edu');
  assert.deepEqual([res.status, await res.json()], [200, { ok: true }]);
  assert.equal(sent().length, 1);
});

test('used, unknown and team-plan codes go back to /students, not to a full-price checkout', async () => {
  const stripe = fakeStripe();
  await ask('jo@nyu.edu');
  const { code } = stripe.codes[0];
  assert.match((await buy('team-annual', code)).headers.get('location'), /\/students\?code=unavailable/);
  assert.match((await buy('individual-annual', 'NOPE')).headers.get('location'), /\/students\?code=unavailable/);
  stripe.codes[0].active = false;
  assert.match((await buy('individual-annual', code)).headers.get('location'), /\/students\?code=unavailable/);
  assert.equal(stripe.sessions.length, 0);
});

test('a failed email can be retried straight away with the same code', async () => {
  const stripe = fakeStripe();
  outside.handler = () => new Response('down', { status: 500 });
  assert.equal((await ask('jo@nyu.edu')).status, 503);
  outside.handler = () => Response.json({ id: 'email_1' });
  assert.equal((await ask('jo@nyu.edu')).status, 200);
  assert.equal(stripe.codes.length, 1);
  assert.equal(sent().length, 2);
});

test('nothing is issued while Lemon Squeezy still runs checkout, or for other addresses', async () => {
  const stripe = fakeStripe();
  assert.equal((await ask('jo@gmail.com')).status, 422);
  assert.equal((await students(new Request('https://x/api/students', { method: 'POST', body: 'email=jo@nyu.edu' }))).status, 415);
  delete process.env.CHECKOUT_PROVIDER;
  assert.equal((await ask('jo@nyu.edu')).status, 503);
  assert.equal(stripe.codes.length, 0);
  assert.equal(sent().length, 0);
});
