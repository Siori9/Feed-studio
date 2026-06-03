import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { pool } from './pool.js';

const migrationsDir = fileURLToPath(new URL('./migrations', import.meta.url));

/**
 * Applique les migrations SQL versionnées (migrations/NNN_*.sql) qui n'ont pas
 * encore été exécutées, dans l'ordre alphabétique. Chaque fichier tourne dans
 * sa propre transaction. Idempotent : relancer ne réapplique rien.
 */
export async function migrate(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename   TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  const files = (await readdir(migrationsDir))
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const { rows } = await pool.query<{ filename: string }>('SELECT filename FROM schema_migrations');
  const applied = new Set(rows.map((r) => r.filename));

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(`${migrationsDir}/${file}`, 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
      await client.query('COMMIT');
      console.log(`[migrate] appliqué : ${file}`);
    } catch (err) {
      await client.query('ROLLBACK');
      console.error(`[migrate] échec sur ${file}`);
      throw err;
    } finally {
      client.release();
    }
  }
  console.log('[migrate] à jour.');
}

// Permet `npm run migrate` en standalone.
if (import.meta.url === `file://${process.argv[1]}`) {
  migrate()
    .then(() => pool.end())
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
