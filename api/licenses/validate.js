import { licenseEndpoint } from '../_lib/http.js';
import { validateLicense } from '../_lib/licenses.js';

export const POST = licenseEndpoint(['license_key'], (f) => validateLicense(f.license_key, f.instance_id));
