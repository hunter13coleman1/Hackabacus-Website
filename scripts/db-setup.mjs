import { closePool } from '../api/_lib/db.js';
import { setupDatabase } from '../api/_lib/import.js';

await setupDatabase();
await closePool();
console.log('License tables are ready.');
