'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const macRelease = require('../mac-release.js');

function fixture(name) {
  const file = path.join(__dirname, 'fixtures', name);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function fakeButton() {
  const attributes = new Map();
  const classes = new Set();
  return {
    href: '',
    setAttribute(name, value) { attributes.set(name, value); },
    removeAttribute(name) { attributes.delete(name); if (name === 'href') this.href = ''; },
    hasAttribute(name) { return attributes.has(name); },
    getAttribute(name) { return attributes.get(name); },
    classList: {
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      contains(name) { return classes.has(name); }
    }
  };
}

test('accepts a complete stable Mac manifest', () => {
  assert.equal(macRelease.validateManifest(fixture('mac-version-valid.json')), true);
});

test('rejects an invalid fixture', () => {
  assert.equal(macRelease.validateManifest(fixture('mac-version-invalid.json')), false);
});

test('rejects a version that is not valid semantic versioning', () => {
  const manifest = fixture('mac-version-valid.json');
  manifest.version = '1.0.0-01';
  assert.equal(macRelease.validateManifest(manifest), false);
});

test('rejects an otherwise valid manifest with a malicious download URL', () => {
  const manifest = fixture('mac-version-valid.json');
  manifest.downloadUrl = 'https://zqfgy3elexr444hc.public.blob.vercel-storage.com.evil.example/mac/releases/Hackabacus.pkg';
  assert.equal(macRelease.validateManifest(manifest), false);
});

test('rejects an artifact outside the dedicated Mac release path', () => {
  const manifest = fixture('mac-version-valid.json');
  manifest.downloadUrl = 'https://zqfgy3elexr444hc.public.blob.vercel-storage.com/Hackabacus.pkg';
  assert.equal(macRelease.validateManifest(manifest), false);
});

test('rejects a release without native acceptance', () => {
  const manifest = fixture('mac-version-valid.json');
  manifest.nativeAcceptance = false;
  assert.equal(macRelease.validateManifest(manifest), false);
});

test('keeps the download disabled when fetching fails', async () => {
  const button = fakeButton();
  button.href = 'https://example.com/fallback.pkg';
  const enabled = await macRelease.initialize(
    { button },
    async () => { throw new Error('network failure'); }
  );

  assert.equal(enabled, false);
  assert.equal(button.href, '');
  assert.equal(button.hasAttribute('href'), false);
  assert.equal(button.getAttribute('aria-disabled'), 'true');
  assert.equal(button.classList.contains('is-disabled'), true);
});

test('enables the exact manifest artifact after validation', async () => {
  const manifest = fixture('mac-version-valid.json');
  const button = fakeButton();
  const version = { textContent: '' };
  const minimumMacOS = { textContent: '' };
  const minimumOffice = { textContent: '' };
  const releaseNotes = { textContent: '' };
  const status = { textContent: '' };
  const enabled = await macRelease.initialize(
    { button, version, minimumMacOS, minimumOffice, releaseNotes, status },
    async () => ({ ok: true, json: async () => manifest })
  );

  assert.equal(enabled, true);
  assert.equal(button.href, manifest.downloadUrl);
  assert.equal(button.hasAttribute('download'), true);
  assert.equal(button.hasAttribute('aria-disabled'), false);
  assert.equal(version.textContent, 'v1.0.0');
  assert.equal(minimumMacOS.textContent, manifest.minimumMacOS);
  assert.equal(minimumOffice.textContent, manifest.minimumOffice);
  assert.equal(releaseNotes.textContent, manifest.releaseNotes);
});

test('both pages ship with Mac disabled and an independent Windows link', () => {
  for (const [pageName, macId, windowsId] of [
    ['download.html', 'mac-download', 'win-download'],
    ['installation.html', 'install-mac-download', 'install-download']
  ]) {
    const html = fs.readFileSync(path.join(__dirname, '..', pageName), 'utf8');
    const macTag = html.match(new RegExp(`<a[^>]*id="${macId}"[^>]*>`));
    const windowsTag = html.match(new RegExp(`<a[^>]*id="${windowsId}"[^>]*>`));

    assert.ok(macTag, `${pageName} has a Mac control`);
    assert.doesNotMatch(macTag[0], /\shref=/);
    assert.match(macTag[0], /aria-disabled="true"/);
    assert.ok(windowsTag, `${pageName} keeps its Windows control`);
    assert.match(windowsTag[0], /\shref="https:\/\//);
  }
});
