import { timingSafeEqual } from 'node:crypto';

/** Vercel sends CRON_SECRET with each scheduled run. */
export function isCronRequest(request) {
  const secret = process.env.CRON_SECRET;
  const given = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from(`Bearer ${secret}`);
  return Boolean(secret) && given.length === expected.length && timingSafeEqual(given, expected);
}

export const json = (body, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** Wrap a license operation as a POST endpoint taking form or JSON fields. */
export function licenseEndpoint(requiredFields, operation) {
  return async function POST(request) {
    let fields;
    try {
      const isJson = (request.headers.get('content-type') || '').includes('application/json');
      fields = isJson ? await request.json() : Object.fromEntries(await request.formData());
    } catch {
      return json({ error: 'Could not read the request.' }, 400);
    }

    const clean = {};
    for (const name of ['license_key', 'instance_id', 'instance_name']) {
      const value = fields?.[name];
      if (typeof value === 'string' && value.trim()) clean[name] = value.trim().slice(0, 255);
    }
    const missing = requiredFields.find((name) => !clean[name]);
    if (missing) return json({ error: `The ${missing} field is required.` }, 422);

    try {
      const { httpStatus, body } = await operation(clean);
      return json(body, httpStatus);
    } catch (err) {
      // No "valid" flag here on purpose: the add-in must treat this as an outage and use its
      // offline grace period, not as a revoked license.
      console.error('License request failed', err);
      return json({ error: 'The license server is temporarily unavailable.' }, 503);
    }
  };
}
