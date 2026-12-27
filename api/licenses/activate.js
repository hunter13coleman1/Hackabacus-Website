import { licenseEndpoint } from '../_lib/http.js';
import { activateLicense } from '../_lib/licenses.js';

export const POST = licenseEndpoint(['license_key', 'instance_name'], (f) => activateLicense(f.license_key, f.instance_name));
