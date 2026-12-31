import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addLicense, outside, query, setup } from './helpers.js';
import { sendEmail, sendUpdateEmails } from '../api/_lib/email.js';
import { GET } from '../api/cron/email-update.js';

setup();
process.env.RESEND_API_KEY = 're_test';
process.env.CRON_SECRET = 'a-long-random-secret';
const key = (n) => `AAAAAAAA-0000-4000-8000-00000000000${n}`;
const sent = () => outside.calls.map((c) => JSON.parse(c.body));
const run = async (mode, secret = 'a-long-random-secret') => {
  if (mode) process.env.UPDATE_EMAIL = mode; else delete process.env.UPDATE_EMAIL;
  const res = await GET(new Request('https://x/api/cron/email-update', { headers: { authorization: `Bearer ${secret}` } }));
  return { status: res.status, body: await res.json() };
};

async function customers() {
  outside.handler = () => Response.json({ id: 'email_1' });
  await addLicense({ key: key(1), customer_name: 'Pat Lee', customer_email: 'pat@example.com' });
  await addLicense({ key: key(2), customer_email: 'PAT@example.com' });
  await addLicense({ key: key(3), customer_email: 'sam@example.com', source: 'manual' });
  await addLicense({ key: key(4), customer_email: 'expired@example.com', expires_at: '2020-01-01' });
  await addLicense({ key: key(5), customer_email: 'disabled@example.com', status: 'disabled' });
  await addLicense({ key: key(6), customer_email: 'new@example.com', source: 'stripe' });
}

test('nothing is sent until UPDATE_EMAIL is set, and only with the cron secret', async () => {
  await customers();
  assert.equal((await run('send', 'wrong')).status, 401);
  assert.deepEqual((await run()).body, { mode: 'preview', customers_waiting: 2, licenses_waiting: 3, licenses_emailed: 0 });
  assert.equal((await run('SEND')).body.sent, undefined);
  assert.equal(outside.calls.length, 0);
});

test('the test mode sends only a sample to us', async () => {
  await customers();
  assert.equal((await run('test')).body.customers_waiting, 2);
  assert.deepEqual(sent().map((e) => e.to), [['hunter@hackabacus.com']]);
  assert.ok(!JSON.stringify(sent()).includes('AAAAAAAA'));
});

test('each active customer gets one email with only their own keys, however often it runs', async () => {
  await customers();
  const { body } = await run('send');
  assert.deepEqual(body, { mode: 'send', sent: 2, failed: 0, customers_waiting: 0, licenses_waiting: 0, licenses_emailed: 3 });
  const [pat, sam] = sent();
  assert.deepEqual([pat.to, sam.to], [['pat@example.com'], ['sam@example.com']]);
  assert.ok(pat.text.startsWith('Hi Pat,') && pat.text.includes(key(1)) && pat.text.includes(key(2)) && !pat.text.includes(key(3)));
  assert.ok(sam.text.includes(key(3)) && !sam.text.includes(key(1)));
  assert.ok(!JSON.stringify(body).includes('@'));
  await run('send');
  assert.equal(outside.calls.length, 2);
});

test('the download link is clickable, and readable in plain text', async () => {
  await customers();
  await run('test');
  const [{ html, text }] = sent();
  assert.ok(html.includes('then <a href="https://www.hackabacus.com/download">download the latest version</a> and run'));
  assert.ok(text.includes('then download the latest version (https://www.hackabacus.com/download) and run'));
});

test('only links to our own site are clickable', async () => {
  outside.handler = () => Response.json({ id: 'e' });
  await sendEmail({ to: 'a@example.com', subject: 's', lines: ['[x](https://evil.example/)', 'https://www.hackabacus.com.evil.example/a', 'See https://www.hackabacus.com/a.'] });
  assert.deepEqual(sent()[0].html.match(/<a [^>]*>/g), ['<a href="https://www.hackabacus.com/a">']);
});

test('overlapping runs never email anyone twice', async () => {
  await customers();
  await Promise.all([1, 2, 3].map(() => sendUpdateEmails(50, 1)));
  assert.equal(outside.calls.length, 2);
});

test('one failed email does not stop the others, and is retried on the next run', async () => {
  await customers();
  outside.handler = (url, init) => (init.body.includes('pat@') ? new Response('down', { status: 500 }) : Response.json({ id: 'e' }));
  assert.deepEqual(await sendUpdateEmails(50, 1), { sent: 1, failed: 1 });
  outside.handler = () => Response.json({ id: 'e' });
  assert.deepEqual(await sendUpdateEmails(50, 1), { sent: 1, failed: 0 });
  assert.equal((await query('select count(*) as n from licenses where update_emailed_at is not null')).rows[0].n, 3);
});
