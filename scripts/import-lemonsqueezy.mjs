// Runs the Lemon Squeezy import by hand. The daily job in api/cron does the same thing.
// Prints a preview by default; add --apply to save.
// Usage: LEMONSQUEEZY_API_KEY=... DATABASE_URL=... npm run ls:import -- --apply
import { closePool, query } from '../api/_lib/db.js';
import { runImport, setupDatabase } from '../api/_lib/import.js';

const apply = process.argv.includes('--apply');
if (apply) await setupDatabase();
console.table((await runImport({ apply })).map(({ limit, active, ...row }) => row));
if (apply) {
  const { rows } = await query('select count(*) as licenses from licenses');
  console.log(`Database now holds ${rows[0].licenses} licenses.`);
  await closePool();
} else {
  console.log('Preview only. Run again with --apply to save.');
}
