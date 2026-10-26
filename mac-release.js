(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HackabacusMacRelease = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MANIFEST_URL = 'https://zqfgy3elexr444hc.public.blob.vercel-storage.com/mac/version.json';
  const BLOB_ORIGIN = 'https://zqfgy3elexr444hc.public.blob.vercel-storage.com';
  const RELEASE_PATH_PREFIX = '/mac/releases/';
  const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
  const SHA256 = /^[0-9a-fA-F]{64}$/;
  const COMMIT_SHA = /^[0-9a-fA-F]{40}$/;

  function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
  }

  function isApprovedDownloadUrl(value) {
    if (!isNonEmptyString(value)) return false;

    try {
      const url = new URL(value);
      return url.protocol === 'https:' &&
        url.origin === BLOB_ORIGIN &&
        url.pathname.startsWith(RELEASE_PATH_PREFIX) &&
        url.pathname.length > RELEASE_PATH_PREFIX.length &&
        url.username === '' &&
        url.password === '' &&
        url.search === '' &&
        url.hash === '';
    } catch (_) {
      return false;
    }
  }

  function validateManifest(manifest) {
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return false;

    return manifest.schemaVersion === 1 &&
      manifest.platform === 'mac' &&
      manifest.channel === 'stable' &&
      typeof manifest.version === 'string' && SEMVER.test(manifest.version) &&
      isApprovedDownloadUrl(manifest.downloadUrl) &&
      typeof manifest.sha256 === 'string' && SHA256.test(manifest.sha256) &&
      isNonEmptyString(manifest.minimumMacOS) &&
      isNonEmptyString(manifest.minimumOffice) &&
      isNonEmptyString(manifest.releaseNotes) &&
      typeof manifest.windowsReviewedThrough === 'string' && COMMIT_SHA.test(manifest.windowsReviewedThrough) &&
      manifest.nativeAcceptance === true;
  }

  async function fetchStableManifest(fetchImpl) {
    const request = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!request) throw new Error('Fetch is unavailable');

    const response = await request(MANIFEST_URL, { cache: 'no-store' });
    if (!response || !response.ok) throw new Error('Mac release manifest request failed');

    const manifest = await response.json();
    if (!validateManifest(manifest)) throw new Error('Mac release manifest is invalid');
    return manifest;
  }

  function enableDownload(manifest, elements) {
    const button = elements.button;
    button.href = manifest.downloadUrl;
    button.setAttribute('download', '');
    button.removeAttribute('aria-disabled');
    button.removeAttribute('tabindex');
    button.classList.remove('is-disabled');

    if (elements.version) elements.version.textContent = 'v' + manifest.version;
    if (elements.status) elements.status.textContent = 'Stable Mac release available.';
    if (elements.minimumMacOS) elements.minimumMacOS.textContent = manifest.minimumMacOS;
    if (elements.minimumOffice) elements.minimumOffice.textContent = manifest.minimumOffice;
    if (elements.releaseNotes) elements.releaseNotes.textContent = manifest.releaseNotes;
  }

  async function initialize(elements, fetchImpl) {
    if (!elements || !elements.button) return false;

    elements.button.removeAttribute('href');
    elements.button.removeAttribute('download');
    elements.button.setAttribute('aria-disabled', 'true');
    elements.button.setAttribute('tabindex', '0');
    elements.button.classList.add('is-disabled');

    try {
      const manifest = await fetchStableManifest(fetchImpl);
      enableDownload(manifest, elements);
      return true;
    } catch (_) {
      return false;
    }
  }

  return {
    MANIFEST_URL,
    validateManifest,
    fetchStableManifest,
    initialize
  };
});
