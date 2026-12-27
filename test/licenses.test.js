import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addLicense, getLicense, lemonSqueezyLive, outside, post, query, setup } from './helpers.js';
import { POST as activate } from '../api/licenses/activate.js';
import { POST as deactivate } from '../api/licenses/deactivate.js';
import { POST as validate } from '../api/licenses/validate.js';

setup();
const KEY = 'AAAAAAAA-0000-4000-8000-000000000001';
const OLD = 'f90ec370-fd83-46a5-8bbd-44a241e78665';

const lsAnswer = (over = {}) => Response.json({
  valid: true, error: null,
  license_key: { id: 1, status: 'active', key: KEY, activation_limit: 2, activation_usage: 1, expires_at: null },
  instance: { id: OLD, name: 'DESKTOP-1', created_at: '2026-08-24T19:45:00.000000Z' },
  meta: { store_id: 323910, order_id: 7, product_id: 9, customer_name: 'A Buyer', customer_email: 'buyer@example.com' },
  ...over,
});

test('an imported machine keeps validating after the shutdown, without contacting Lemon Squeezy', async () => {
  const lic = await addLicense();
  await query('insert into activations (id, license_id, name) values ($1, $2, $3)', [OLD, lic.id, 'DESKTOP-1']);
  const { status, body } = await post(validate, { license_key: KEY.toLowerCase(), instance_id: OLD });
  assert.equal(status, 200);
  assert.equal(body.valid, true);
  assert.equal(body.license_key.status, 'active');
  assert.equal(body.meta.store_id, 323910);
  assert.equal(outside.calls.length, 0);
});

test('activation enforces the limit, reuses a machine\'s slot, and frees slots on deactivation', async () => {
  await addLicense();
  const a = await post(activate, { license_key: KEY, instance_name: 'A' });
  await post(activate, { license_key: KEY, instance_name: 'B' });
  assert.equal((await post(activate, { license_key: KEY, instance_name: 'A' })).body.instance.id, a.body.instance.id);
  const c = await post(activate, { license_key: KEY, instance_name: 'C' });
  assert.equal(c.body.activated, false);
  assert.match(c.body.error, /activation limit/);
  assert.equal((await post(deactivate, { license_key: KEY, instance_id: a.body.instance.id })).body.deactivated, true);
  assert.equal((await post(validate, { license_key: KEY, instance_id: a.body.instance.id })).body.valid, false);
  assert.equal((await post(activate, { license_key: KEY, instance_name: 'C' })).body.activated, true);
});

test('two machines racing for the last slot cannot both win', async () => {
  await addLicense({ activation_limit: 1 });
  const results = await Promise.all(['A', 'B', 'C'].map((n) => post(activate, { license_key: KEY, instance_name: n })));
  assert.equal(results.filter((r) => r.body.activated).length, 1);
});

test('expired, disabled and unknown licenses are refused', async () => {
  await addLicense({ expires_at: new Date(Date.now() - 1000) });
  assert.equal((await post(validate, { license_key: KEY })).body.license_key.status, 'expired');
  await query("update licenses set status = 'disabled', expires_at = null");
  assert.equal((await post(activate, { license_key: KEY, instance_name: 'A' })).body.activated, false);
  assert.equal((await post(validate, { license_key: 'nope' })).status, 404);
  assert.equal((await post(validate, {})).status, 422);
});

test('a database outage never looks like an invalid license', async () => {
  await query('alter table licenses rename to licenses_away');
  try {
    const { status, body } = await post(validate, { license_key: KEY });
    assert.equal(status, 503);
    assert.equal('valid' in body, false);
  } finally {
    await query('alter table licenses_away rename to licenses');
  }
});

test('before the shutdown, a key we have never seen is copied over from Lemon Squeezy', async () => {
  lemonSqueezyLive();
  outside.handler = () => lsAnswer();
  assert.equal((await post(validate, { license_key: KEY, instance_id: OLD })).body.valid, true);
  process.env.LEMONSQUEEZY_CUTOFF = '2000-01-01T00:00:00Z';
  assert.equal((await post(validate, { license_key: KEY, instance_id: OLD })).body.valid, true);
  assert.equal(outside.calls.length, 1);
});

test('before the shutdown, Lemon Squeezy activations and cancellations are respected', async () => {
  lemonSqueezyLive();
  await addLicense();
  outside.handler = () => lsAnswer({ activated: true });
  assert.equal((await post(activate, { license_key: KEY, instance_name: 'DESKTOP-1' })).body.instance.id, OLD);
  outside.handler = () => lsAnswer({
    valid: false, license_key: { id: 1, status: 'expired', key: KEY, activation_limit: 2 } });
  const { body } = await post(validate, { license_key: KEY, instance_id: OLD });
  assert.equal(body.valid, false);
  assert.equal((await getLicense(KEY)).status, 'expired');
});

for (const [name, handler] of Object.entries({
  'is unreachable': () => { throw new TypeError('fetch failed'); },
  'serves an HTML goodbye page': () => new Response('<h1>Goodbye</h1>', { status: 410 }),
  'forgets our keys': () => Response.json({ valid: false, error: 'license_key not found.', license_key: null }, { status: 404 }),
})) {
  test(`customers stay licensed if Lemon Squeezy ${name} early`, async () => {
    lemonSqueezyLive();
    const lic = await addLicense();
    await query('insert into activations (id, license_id, name) values ($1, $2, $3)', [OLD, lic.id, 'DESKTOP-1']);
    outside.handler = handler;
    assert.equal((await post(validate, { license_key: KEY, instance_id: OLD })).body.valid, true);
  });
}

test('keys from another Lemon Squeezy store are not accepted', async () => {
  lemonSqueezyLive();
  outside.handler = () => lsAnswer({ meta: { store_id: 1 } });
  assert.equal((await post(validate, { license_key: KEY })).body.valid, false);
  assert.equal(await getLicense(KEY), undefined);
});
