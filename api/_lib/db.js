import pg from 'pg';

// Lemon Squeezy IDs are bigint; they are far below 2^53, so plain numbers are safe.
pg.types.setTypeParser(20, Number);

let pool;

export function getPool() {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!connectionString) throw new Error('DATABASE_URL is not set');
    pool = new pg.Pool({ connectionString, max: 3, connectionTimeoutMillis: 5000, idleTimeoutMillis: 10000 });
    pool.on('error', (err) => console.error('Idle database client error', err));
  }
  return pool;
}

export const query = (text, params) => getPool().query(text, params);

export async function transaction(fn) {
  const client = await getPool().connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function closePool() {
  if (pool) await pool.end();
  pool = undefined;
}
