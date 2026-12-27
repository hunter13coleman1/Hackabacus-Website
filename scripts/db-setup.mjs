import { readFile } from 'node:fs/promises';
import { closePool, query } from '../api/_lib/db.js';

await query(await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
await closePool();
console.log('License tables are ready.');
