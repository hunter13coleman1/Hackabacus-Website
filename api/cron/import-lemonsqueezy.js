import { timingSafeEqual } from 'node:crypto';
import { json } from '../_lib/http.js';
import { runImport, setupDatabase } from '../_lib/import.js';
import { lemonSqueezyIsLive } from '../_lib/lemonsqueezy.js';

// Runs daily (see vercel.json) until the shutdown. Vercel sends CRON_SECRET with each run.
export async function GET(request) {
  const secret = process.env.CRON_SECRET;
  const given = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from(`Bearer ${secret}`);
  if (!secret || given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return json({ error: 'Not allowed.' }, 401);
  }

  if (!lemonSqueezyIsLive()) return json({ skipped: 'Lemon Squeezy has shut down.' });

  const missing = [
    !(process.env.DATABASE_URL || process.env.POSTGRES_URL) && 'DATABASE_URL',
    !process.env.LEMONSQUEEZY_API_KEY && 'LEMONSQUEEZY_API_KEY',
  ].filter(Boolean);
  if (missing.length) {
    console.error(`Import skipped. Missing in Vercel: ${missing.join(', ')}`);
    return json({ error: 'Not set up yet.', missing }, 503);
  }

  try {
    await setupDatabase();
    const summary = summarize(await runImport({ apply: true }));
    console.log('Lemon Squeezy import finished', JSON.stringify(summary));
    return json(summary);
  } catch (err) {
    console.error('Lemon Squeezy import failed', err);
    return json({ error: 'The import failed. See the function log.' }, 500);
  }
}

/** Totals only: customer details must not end up in the logs. */
function summarize(report) {
  const computersAllowed = {};
  for (const { product, limit } of report) {
    const limits = (computersAllowed[product] ??= {});
    limits[limit] = (limits[limit] ?? 0) + 1;
  }
  return {
    licenses: report.length,
    saved: report.filter((r) => r.result === 'saved').length,
    machines: report.reduce((n, r) => n + r.active, 0),
    computersAllowed, // { product: { limit: number of licenses } }
  };
}
