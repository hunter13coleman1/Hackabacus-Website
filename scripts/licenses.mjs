// Manage licenses by hand, replacing the Lemon Squeezy dashboard.
import { parseArgs } from 'node:util';
import { closePool, query } from '../api/_lib/db.js';
import { newLicenseKey, normalizeKey } from '../api/_lib/licenses.js';
import { PLANS, getPlan } from '../api/_lib/plans.js';

const USAGE = `Usage: npm run licenses -- <command>
  find <email or key>
  issue --email a@b.com --plan <plan> [--name "Full Name"] [--seats 1] [--expires 2028-01-01]
  extend <key> <date or never>
  disable <key>
  enable <key>
  reset <key>                 free up every activated machine (before the Lemon Squeezy
                              cutoff, reset imported keys in its dashboard instead)
  link <key> <sub_...>        attach a migrated Stripe subscription
extend, disable and enable put the license under manual control: billing no longer changes it.
Plans: ${Object.keys(PLANS).join(', ')}`;

function parseDate(text) {
  if (text === 'never') return null;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) throw new Error(`Not a date: ${text}`);
  return date;
}

export async function run(argv) {
  const { values: opt, positionals: [command, target, value] } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { email: { type: 'string' }, plan: { type: 'string' }, name: { type: 'string' }, seats: { type: 'string' }, expires: { type: 'string' } },
  });

  const update = async (set, ...params) => {
    if (!target) throw new Error(USAGE);
    const { rows } = await query(
      `update licenses set ${set}, updated_at = now() where key = $1 returning *`, [normalizeKey(target), ...params]);
    if (!rows.length) throw new Error('No license with that key.');
    return rows;
  };

  switch (command) {
    case 'find':
      return (await query(
        `select l.*, (select count(*)::int from activations a where a.license_id = l.id and a.deactivated_at is null) as machines
           from licenses l where l.key = $1 or lower(l.customer_email) = lower($2) order by l.id`,
        [normalizeKey(target), target])).rows;
    case 'issue': {
      const plan = getPlan(opt.plan);
      if (!plan || !opt.email) throw new Error(USAGE);
      const seats = Number(opt.seats ?? 1);
      if (!Number.isInteger(seats) || seats < 1) throw new Error('--seats must be a whole number of 1 or more.');
      return (await query(
        `insert into licenses (key, source, plan, activation_limit, expires_at, customer_name, customer_email)
         values ($1, 'manual', $2, $3, $4, $5, $6) returning *`,
        [newLicenseKey(), opt.plan, plan.activations * seats, parseDate(opt.expires ?? 'never'), opt.name ?? null, opt.email])).rows;
    }
    // Overrides switch the license to manual control so Lemon Squeezy or Stripe cannot undo them.
    case 'extend':
      if (!value) throw new Error(USAGE);
      return update("source = 'manual', status = 'active', expires_at = $2", parseDate(value));
    case 'disable':
      return update("source = 'manual', status = 'disabled'");
    case 'enable':
      return update("source = 'manual', status = 'active'");
    case 'link':
      if (!value?.startsWith('sub_')) throw new Error(USAGE);
      return update("source = 'stripe', status = 'active', expires_at = null, stripe_subscription_id = $2", value);
    case 'reset': {
      const rows = await update('status = status');
      await query('update activations set deactivated_at = now() where license_id = $1 and deactivated_at is null', [rows[0].id]);
      return rows;
    }
    default:
      throw new Error(USAGE);
  }
}

if (process.argv[1]?.endsWith('licenses.mjs')) {
  try {
    const rows = await run(process.argv.slice(2));
    console.table(rows.map((r) => ({
      key: r.key, email: r.customer_email,
      location: [r.customer_city, r.customer_region, r.customer_country].filter(Boolean).join(', '),
      plan: r.plan, source: r.source, status: r.status,
      machines: `${r.machines ?? '-'} / ${r.activation_limit ?? 'unlimited'}`,
      expires: r.expires_at?.toISOString().slice(0, 10) ?? 'never',
    })));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}
