// Copies every Lemon Squeezy license, activated machine and paid-through date into our database.
// Safe to run repeatedly: licenses that already moved to Stripe or manual control are left alone.
import { readFile } from 'node:fs/promises';
import { query, transaction } from './db.js';
import { normalizeKey, paidThrough, saveLocation, upsertActivation } from './licenses.js';
import { STORE_ID } from './plans.js';

/** Create any missing tables. */
export async function setupDatabase() {
  await query(await readFile(new URL('../../db/schema.sql', import.meta.url), 'utf8'));
}

export async function fetchAll(path, params = {}) {
  const url = new URL(`https://api.lemonsqueezy.com/v1/${path}`);
  Object.entries({ 'page[size]': 100, ...params }).forEach(([k, v]) => url.searchParams.set(k, v));
  const items = [];
  for (let next = url.href; next;) {
    const res = await fetch(next, {
      headers: { Accept: 'application/vnd.api+json', Authorization: `Bearer ${process.env.LEMONSQUEEZY_API_KEY}` },
    });
    if (!res.ok) throw new Error(`Lemon Squeezy ${path} returned ${res.status}: ${await res.text()}`);
    const body = await res.json();
    items.push(...body.data);
    next = body.links?.next;
  }
  return items;
}

/** An empty answer after earlier imports means Lemon Squeezy is broken, not that every customer left. */
async function refuseIfWiped(keys, instances) {
  const { rows: [saved] } = await query(
    `select count(distinct l.id) as licenses, count(a.id) as machines
       from licenses l left join activations a on a.license_id = l.id and a.deactivated_at is null
      where l.source = 'lemonsqueezy'`);
  if ((saved.licenses && !keys.length) || (saved.machines && !instances.length)) {
    throw new Error('Lemon Squeezy returned no licenses or no machines, so nothing was changed.');
  }
}

export async function runImport({ apply }) {
  const storeFilter = { 'filter[store_id]': STORE_ID };
  const [keys, instances, subscriptions, orders, customers] = await Promise.all([
    fetchAll('license-keys', storeFilter),
    fetchAll('license-key-instances'),
    fetchAll('subscriptions', storeFilter),
    fetchAll('orders', storeFilter),
    // Location is nice to have: failing to get it must not stop the licenses from being copied.
    fetchAll('customers', storeFilter).catch((err) => {
      console.error('Customer locations skipped', err.message);
      return [];
    }),
  ]);
  if (apply) await refuseIfWiped(keys, instances);

  const subByOrder = new Map(subscriptions.map((s) => [s.attributes.order_id, s]));
  const orderById = new Map(orders.map((o) => [Number(o.id), o]));

  const customerById = new Map(customers.map((c) => [Number(c.id), c.attributes]));

  const report = [];
  for (const { id, attributes: a } of keys) {
    const sub = subByOrder.get(a.order_id);
    const item = orderById.get(a.order_id)?.attributes.first_order_item;
    const machines = instances.filter((i) => Number(i.attributes.license_key_id) === Number(id));
    const license = {
      key: normalizeKey(a.key),
      status: a.disabled ? 'disabled' : a.status === 'expired' ? 'expired' : 'active',
      limit: a.activation_limit || null,
      expires: a.expires_at ? new Date(a.expires_at) : paidThrough(sub?.attributes),
    };

    const { city, region, country } = customerById.get(Number(a.customer_id)) ?? {};

    let result = 'preview';
    if (apply) {
      result = await transaction(async (db) => {
        const { rows } = await db.query(
          `insert into licenses (key, source, status, activation_limit, expires_at, customer_name, customer_email,
                                 ls_order_id, ls_subscription_id, ls_product_id, created_at, key_emailed_at)
           values ($1, 'lemonsqueezy', $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
           on conflict (key) do update set
             status = excluded.status, activation_limit = excluded.activation_limit, expires_at = excluded.expires_at,
             customer_name = excluded.customer_name, customer_email = excluded.customer_email,
             ls_order_id = excluded.ls_order_id, ls_subscription_id = excluded.ls_subscription_id,
             ls_product_id = excluded.ls_product_id, updated_at = now()
           where licenses.source = 'lemonsqueezy'
           returning id`,
          [license.key, license.status, license.limit, license.expires, a.user_name || null, a.user_email || null,
            a.order_id, sub ? Number(sub.id) : null, a.product_id, a.created_at]);
        await saveLocation(license.key, { city, region, country }, db);
        if (!rows.length) return 'kept (not Lemon Squeezy)';
        for (const m of machines) {
          await upsertActivation(rows[0].id, m.attributes.identifier, m.attributes.name, m.attributes.created_at, db);
        }
        await db.query(
          'update activations set deactivated_at = now() where license_id = $1 and deactivated_at is null and id <> all($2)',
          [rows[0].id, machines.map((m) => m.attributes.identifier)]);
        return 'saved';
      });
    }

    report.push({
      key: `...${license.key.slice(-6)}`,
      email: a.user_email,
      product: [item?.product_name, item?.variant_name].filter(Boolean).join(' / ') || a.product_id,
      location: [city, region, country].filter(Boolean).join(', '),
      status: license.status,
      limit: license.limit ?? 'unlimited',
      active: machines.length,
      machines: `${machines.length} of ${license.limit ?? 'unlimited'}`,
      expires: license.expires?.toISOString().slice(0, 10) ?? 'never',
      result,
    });
  }
  return report;
}
