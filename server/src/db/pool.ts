import pg from 'pg';
import { env } from '../lib/env.js';

const { Pool } = pg;

// Clever Cloud fournit DATABASE_URL ; SSL requis en production managée.
const needsSsl = /\bsslmode=require\b/.test(env.databaseUrl) || process.env.NODE_ENV === 'production';

export const pool = new Pool({
  connectionString: env.databaseUrl,
  ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
});

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<pg.QueryResult<T>> {
  return pool.query<T>(text, params as never[]);
}

/** Exécute une fonction dans une transaction (BEGIN/COMMIT, ROLLBACK en cas d'erreur). */
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
