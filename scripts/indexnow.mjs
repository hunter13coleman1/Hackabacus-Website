// Tell Bing and other IndexNow search engines which pages changed.
// Usage: node scripts/indexnow.mjs file.html [...]   changed files
//        node scripts/indexnow.mjs --all             every page in sitemap.xml
// Add --dry-run to print the pages without submitting them.
// The key is public by design: it only proves control of the site.
import { readFile } from 'node:fs/promises';

const SITE = 'https://www.hackabacus.com';
const KEY = 'fb468f85f70a37d7ffb9720a6e0ad005';
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const files = args.filter((a) => !a.startsWith('--'));

const sitemap = await readFile('sitemap.xml', 'utf8');
const known = new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]));
const urlFor = (file) => `${SITE}/${file.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '')}`;
const pages = args.includes('--all')
  ? [...known].map((url) => ({ url }))
  : files.map((file) => ({ file, url: urlFor(file) })).filter((p) => known.has(p.url));

if (!pages.length) {
  console.log('No public pages changed.');
  process.exit(0);
}
console.log(pages.map((p) => p.url).join('\n'));
if (dryRun) process.exit(0);

const get = async (url) => {
  try {
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
};

// Wait until the deploy is live, so crawlers don't read the old version.
const isLive = async () => {
  if ((await get(`${SITE}/${KEY}.txt`))?.trim() !== KEY) return false;
  for (const { file, url } of pages) {
    if (file && (await get(url)) !== (await readFile(file, 'utf8'))) return false;
  }
  return true;
};
const deadline = Date.now() + 10 * 60 * 1000;
while (!(await isLive())) {
  if (Date.now() > deadline) throw new Error('The live site did not match this commit within 10 minutes.');
  await new Promise((r) => setTimeout(r, 20000));
}

const res = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify({
    host: 'www.hackabacus.com',
    key: KEY,
    keyLocation: `${SITE}/${KEY}.txt`,
    urlList: pages.map((p) => p.url),
  }),
});
if (!res.ok) throw new Error(`IndexNow answered ${res.status}: ${await res.text()}`);
console.log(`Submitted ${pages.length} pages (${res.status}).`);
