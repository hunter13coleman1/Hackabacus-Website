import { createHmac, timingSafeEqual } from 'node:crypto';
import { STORE_ID } from './plans.js';

const LICENSE_API = 'https://api.lemonsqueezy.com/v1/licenses';

// Lemon Squeezy shuts down on 2027-03-31. After this moment we never ask it anything.
const DEFAULT_CUTOFF = '2027-03-31T00:00:00Z';

export function lemonSqueezyIsLive(now = new Date()) {
  return now < new Date(process.env.LEMONSQUEEZY_CUTOFF || DEFAULT_CUTOFF);
}

/**
 * Call Lemon Squeezy's public License API (needs no API key).
 * Returns the body only when it is a real answer about one of our licenses. Anything else
 * (network error, outage page, "not found", a changed response during the shutdown) returns
 * null, so callers fall back to our own database rather than locking a customer out.
 */
export async function callLicenseApi(action, params) {
  try {
    const res = await fetch(`${LICENSE_API}/${action}`, {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(6000),
    });
    const body = await res.json();
    if (!body?.license_key?.key || Number(body.meta?.store_id) !== STORE_ID) return null;
    return body;
  } catch (err) {
    console.warn(`Lemon Squeezy ${action} unavailable: ${err.message}`);
    return null;
  }
}

export function verifySignature(rawBody, signature, secret) {
  if (!signature || !secret) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const actual = Buffer.from(signature, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
