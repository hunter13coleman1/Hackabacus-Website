import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addLicense, getLicense, outside, query, setup } from './helpers.js';
import { GET as status, POST as resend } from '../api/licenses/resend.js';

setup();
process.env.RESEND_API_KEY = 're_test';
const KEY = 'AAAAAAAA-0000-4000-8000-000000000001';
const KEY2 = 'BBBBBBBB-0000-4000-8000-000000000002';

const ask = async (email, headers = { 'Content-Type': 'application/json' }) => {
  const res = await resend(new Request('https://x/api/licenses/resend', { method: 'POST', headers, body: JSON.stringify({ email }) }));
  return { status: res.status, body: await res.json() };
};
const sent = () => outside.calls.map((c) => JSON.parse(c.body));
const works = () => { outside.handler = () => Response.json({ id: 'email_1' }); };

test('sends the key only to the address on the license, and never reveals who is a customer', async () => {
  works();
  await addLicense({ customer_email: 'Buyer@Example.com', customer_name: 'Pat Lee' });
  const known = await ask('  buyer@example.COM ');
  const unknown = await ask('stranger@example.com');
  assert.deepEqual(known, unknown);
  assert.deepEqual(known, { status: 200, body: { ok: true } });
  assert.equal(sent().length, 1);
  assert.deepEqual(sent()[0].to, ['Buyer@Example.com']);
  assert.match(sent()[0].text, new RegExp(`^Hi Pat,[^]*${KEY}`));
  assert.ok(!JSON.stringify(known).includes(KEY));
});

test('one email lists every key, marks expired ones, and leaves out disabled ones', async () => {
  works();
  await addLicense({ expires_at: '2020-01-01' });
  await addLicense({ key: KEY2 });
  await addLicense({ key: 'CCCCCCCC-0000-4000-8000-000000000003', status: 'disabled' });
  await ask('buyer@example.com');
  assert.equal(sent().length, 1);
  const { text, html } = sent()[0];
  assert.match(text, new RegExp(`has expired:\\n\\n${KEY}`));
  assert.equal(text.match(/has expired/g).length, 1);
  assert.ok(text.includes(KEY2) && !text.includes('CCCCCCCC'));
  assert.equal(html.match(/monospace/g).length, 2);
});

test('an inbox gets at most one email an hour, even with simultaneous requests', async () => {
  works();
  await addLicense();
  await Promise.all([1, 2, 3, 4].map(() => ask('buyer@example.com')));
  assert.equal(sent().length, 1);
  await query("update licenses set key_emailed_at = now() - interval '61 minutes'");
  await ask('buyer@example.com');
  assert.equal(sent().length, 2);
});

test('a failed send can be retried straight away', async () => {
  await addLicense();
  outside.handler = () => new Response('down', { status: 500 });
  assert.equal((await ask('buyer@example.com')).status, 503);
  assert.equal((await getLicense(KEY)).key_emailed_at, null);
  works();
  assert.equal((await ask('buyer@example.com')).status, 200);
  assert.equal(sent().length, 2);
});

test('bad input sends nothing, and the form stays hidden until email is set up', async () => {
  for (const bad of ['', 'nope', 'a@b', 'a@b.com,c@d.com', 'a@b.com\nBcc: c@d.com', null, { a: 1 }]) {
    assert.equal((await ask(bad)).status, 422, JSON.stringify(bad));
  }
  assert.equal((await ask('a@b.com', { 'Content-Type': 'text/plain' })).status, 415);
  assert.deepEqual(await (await status()).json(), { available: true });
  delete process.env.RESEND_API_KEY;
  try {
    assert.deepEqual(await (await status()).json(), { available: false });
    assert.equal((await ask('buyer@example.com')).status, 503);
  } finally { process.env.RESEND_API_KEY = 're_test'; }
  assert.equal(outside.calls.length, 0);
});
