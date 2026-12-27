import { licenseEndpoint } from '../_lib/http.js';
import { deactivateLicense } from '../_lib/licenses.js';

export const POST = licenseEndpoint(['license_key', 'instance_id'], (f) => deactivateLicense(f.license_key, f.instance_id));
