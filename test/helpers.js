import { readFile } from 'node:fs/promises';
import { after, before, beforeEach } from 'node:test';

if (!process.env.TEST_DATABASE_URL) throw new Error('Set TEST_DATABASE_URL to an empty scratch Postgres database.');
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

export const { query, closePool } = await import('../api/_lib/db.js');

/** Requests to outside services go to whatever the current test puts here. */
export const outside = { handler: null, calls: [] };

export function setup() {
  before(async () => {
    await query(await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
    globalThis.fetch = async (url, init) => {
      outside.calls.push({ url: String(url), body: init?.body });
      if (!outside.handler) throw new Error(`Unexpected request to ${url}`);
      return outside.handler(String(url), init);
    };
  });
  beforeEach(async () => {
    await query('truncate licenses, activations, student_codes restart identity');
    outside.handler = null;
    outside.calls = [];
    process.env.LEMONSQUEEZY_CUTOFF = '2000-01-01T00:00:00Z'; // after shutdown unless a test says otherwise
  });
  after(closePool);
}

export const lemonSqueezyLive = () => { process.env.LEMONSQUEEZY_CUTOFF = '2999-01-01T00:00:00Z'; };

export async function post(handler, fields) {
  const res = await handler(new Request('https://www.hackabacus.com/api', { method: 'POST', body: new URLSearchParams(fields) }));
  return { status: res.status, body: await res.json() };
}

export async function addLicense(values = {}) {
  const row = { key: 'AAAAAAAA-0000-4000-8000-000000000001', source: 'lemonsqueezy', activation_limit: 2, customer_email: 'buyer@example.com', ...values };
  const cols = Object.keys(row);
  const { rows } = await query(
    `insert into licenses (${cols}) values (${cols.map((_, i) => `$${i + 1}`)}) returning *`, Object.values(row));
  return rows[0];
}

export const getLicense = async (key) => (await query('select * from licenses where key = $1', [key])).rows[0];
