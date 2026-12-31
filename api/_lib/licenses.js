import { randomUUID } from 'node:crypto';
import { query, transaction } from './db.js';
import { callLicenseApi, lemonSqueezyIsLive } from './lemonsqueezy.js';
import { STORE_ID, getPlan } from './plans.js';

const DAY_MS = 86_400_000;

export const normalizeKey = (key) => String(key ?? '').trim().toUpperCase();
export const newLicenseKey = () => randomUUID().toUpperCase();

export async function findLicense(key) {
  const { rows } = await query('select * from licenses where key = $1', [normalizeKey(key)]);
  return rows[0] ?? null;
}

export function effectiveStatus(license, now = new Date()) {
  if (license.status !== 'active') return license.status;
  if (license.expires_at && license.expires_at < now) return 'expired';
  return 'active';
}

// ---------------------------------------------------------------------------
// Public operations. Request and response shapes match Lemon Squeezy's License API.
// ---------------------------------------------------------------------------

export async function validateLicense(key, instanceId) {
  let license = await findLicense(key);

  if (askLemonSqueezy(license)) {
    const params = { license_key: String(key).trim() };
    if (instanceId) params.instance_id = instanceId;
    const answer = await callLicenseApi('validate', params);
    if (answer) {
      license = await mirrorFromLemonSqueezy(answer);
      if (instanceId && !answer.instance && answer.license_key.status === 'active') {
        await query('update activations set deactivated_at = now() where id = $1 and license_id = $2 and deactivated_at is null',
          [instanceId, license.id]);
      }
    }
  }

  if (!license) return notFound('valid');

  const status = effectiveStatus(license);
  let instance = null;
  let error = null;

  if (instanceId) {
    const { rows } = await query(
      `update activations set last_seen_at = now()
        where id = $1 and license_id = $2 and deactivated_at is null returning *`,
      [instanceId, license.id]);
    instance = rows[0] ?? null;
    if (!instance) error = 'license_key_instance not found.';
  }
  if (status !== 'active') error = `This license key is ${status}.`;

  return respond(error ? 400 : 200, 'valid', license, instance, error);
}

export async function activateLicense(key, instanceName) {
  let license = await findLicense(key);

  if (askLemonSqueezy(license)) {
    const answer = await callLicenseApi('activate', { license_key: String(key).trim(), instance_name: instanceName });
    if (answer) {
      license = await mirrorFromLemonSqueezy(answer);
      const { rows } = await query('select * from activations where id = $1', [answer.instance?.id ?? '']);
      const ok = answer.activated === true && rows.length === 1;
      return respond(ok ? 200 : 400, 'activated', license, rows[0] ?? null,
        ok ? null : answer.error || 'This license key could not be activated.');
    }
  }

  if (!license) return notFound('activated');

  return transaction(async (db) => {
    // Lock the license so two machines cannot take the last slot at the same time.
    const locked = (await db.query('select * from licenses where id = $1 for update', [license.id])).rows[0];
    const status = effectiveStatus(locked);
    if (status !== 'active') return respond(400, 'activated', locked, null, `This license key is ${status}.`, db);

    const active = (await db.query(
      'select * from activations where license_id = $1 and deactivated_at is null order by created_at', [locked.id])).rows;

    // Re-entering the key on the same machine reuses its slot instead of burning another.
    const existing = active.find((a) => a.name === instanceName);
    if (existing) {
      await db.query('update activations set last_seen_at = now() where id = $1', [existing.id]);
      return respond(200, 'activated', locked, existing, null, db);
    }
    if (locked.activation_limit !== null && active.length >= locked.activation_limit) {
      return respond(400, 'activated', locked, null, 'This license key has reached the activation limit.', db);
    }
    const { rows } = await db.query(
      'insert into activations (id, license_id, name) values ($1, $2, $3) returning *',
      [randomUUID(), locked.id, instanceName]);
    return respond(200, 'activated', locked, rows[0], null, db);
  });
}

export async function deactivateLicense(key, instanceId) {
  let license = await findLicense(key);
  let remoteOk = false;

  if (askLemonSqueezy(license)) {
    const answer = await callLicenseApi('deactivate', { license_key: String(key).trim(), instance_id: instanceId });
    if (answer) {
      license = await mirrorFromLemonSqueezy(answer);
      remoteOk = answer.deactivated === true;
    }
  }
  if (!license) return notFound('deactivated');

  const { rowCount } = await query(
    'update activations set deactivated_at = now() where id = $1 and license_id = $2 and deactivated_at is null',
    [instanceId, license.id]);
  const ok = remoteOk || rowCount === 1;
  return respond(ok ? 200 : 404, 'deactivated', license, null, ok ? null : 'license_key_instance not found.');
}

// ---------------------------------------------------------------------------
// Lemon Squeezy transition
// ---------------------------------------------------------------------------

// Until the cutoff, Lemon Squeezy still bills these customers and older add-in versions still
// activate there, so it has the final say. Unknown keys may be sales made since the last import.
function askLemonSqueezy(license) {
  return lemonSqueezyIsLive() && (!license || license.source === 'lemonsqueezy');
}

/** Copy a License API answer into our database so it survives the shutdown. */
async function mirrorFromLemonSqueezy({ license_key: lk, instance, meta }) {
  const status = lk.status === 'inactive' ? 'active' : lk.status;
  const { rows } = await query(
    `insert into licenses (key, source, status, activation_limit, expires_at, customer_name, customer_email,
                           ls_order_id, ls_product_id, key_emailed_at)
     values ($1, 'lemonsqueezy', $2, $3, $4, $5, $6, $7, $8, now())
     on conflict (key) do update set
       status = excluded.status,
       activation_limit = excluded.activation_limit,
       customer_name = coalesce(excluded.customer_name, licenses.customer_name),
       customer_email = coalesce(excluded.customer_email, licenses.customer_email),
       ls_order_id = coalesce(excluded.ls_order_id, licenses.ls_order_id),
       ls_product_id = coalesce(excluded.ls_product_id, licenses.ls_product_id),
       -- Renewed since the last import: keep it alive until the next import sets the real date.
       expires_at = case when excluded.status = 'active' and licenses.expires_at < now()
                         then now() + interval '14 days' else licenses.expires_at end,
       updated_at = now()
     where licenses.source = 'lemonsqueezy'
     returning *`,
    [normalizeKey(lk.key), status, lk.activation_limit || null, lk.expires_at || null,
      meta.customer_name || null, meta.customer_email || null, meta.order_id || null, meta.product_id || null]);
  // No row means the license moved to Stripe or manual control while we were asking.
  const license = rows[0] ?? (await findLicense(lk.key));

  if (instance?.id) await upsertActivation(license.id, instance.id, instance.name, instance.created_at);
  return license;
}

/** Save where a customer is billed. An answer without a country never replaces a saved location. */
export async function saveLocation(key, { city, region, country }, db = { query }) {
  if (!city && !region && !country) return;
  await db.query(
    `update licenses set customer_city = $2, customer_region = $3, customer_country = $4
      where key = $1 and ($4::text is not null or customer_country is null)`,
    [key, city || null, region || null, country || null]);
}

export async function upsertActivation(licenseId, id, name, createdAt, db = { query }) {
  await db.query(
    `insert into activations (id, license_id, name, created_at) values ($1, $2, $3, coalesce($4, now()))
     on conflict (id) do update set name = excluded.name, last_seen_at = now(), deactivated_at = null`,
    [id, licenseId, name || 'Unknown', createdAt || null]);
}

/** Lemon Squeezy moved a subscription to Stripe: Stripe now decides whether the license is good. */
export async function linkMigratedSubscription({ lsSubscriptionId, lsOrderId, stripeSubscriptionId, stripeCustomerId }) {
  const { rows } = await query(
    `update licenses set source = 'stripe', status = 'active', expires_at = null,
            stripe_subscription_id = $3, stripe_customer_id = $4, updated_at = now()
      where id = (select id from licenses where ls_subscription_id = $1 or ls_order_id = $2
                   order by (ls_subscription_id = $1) desc nulls last, id limit 1)
      returning *`,
    [lsSubscriptionId, lsOrderId, stripeSubscriptionId, stripeCustomerId]);
  return rows[0] ?? null;
}

/** When an imported subscription runs out if it never moves to Stripe. Allows 14 days for late renewals. */
export function paidThrough(subscription) {
  if (!subscription) return null;
  if (subscription.ends_at) return new Date(subscription.ends_at);
  return subscription.renews_at ? new Date(Date.parse(subscription.renews_at) + 14 * DAY_MS) : null;
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

async function respond(httpStatus, flag, license, instance, error, db = { query }) {
  const { rows } = await db.query(
    'select count(*)::int as used from activations where license_id = $1 and deactivated_at is null', [license.id]);
  return {
    httpStatus,
    body: {
      [flag]: !error,
      error,
      license_key: {
        id: license.id,
        status: effectiveStatus(license),
        key: license.key,
        activation_limit: license.activation_limit,
        activation_usage: rows[0].used,
        created_at: license.created_at,
        expires_at: license.expires_at,
      },
      instance: instance && { id: instance.id, name: instance.name, created_at: instance.created_at },
      meta: {
        store_id: STORE_ID,
        product_id: license.ls_product_id ?? 0,
        product_name: getPlan(license.plan)?.name ?? 'Hackabacus',
        customer_name: license.customer_name,
        customer_email: license.customer_email,
      },
    },
  };
}

const notFound = (flag) => ({
  httpStatus: 404,
  body: { [flag]: false, error: 'license_key not found.', license_key: null, instance: null, meta: null },
});
