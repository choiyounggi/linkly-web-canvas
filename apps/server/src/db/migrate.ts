import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));

/** Any fixed number; every server takes the same lock so two never migrate at once. */
const MIGRATION_LOCK_ID = 7_310_012;

/** Migration files in apply order: `NNN_name.sql`, sorted by name. */
export async function listMigrations(dir: string): Promise<string[]> {
  const files = await readdir(dir);
  return files.filter((file) => /^\d{3}_[\w-]+\.sql$/.test(file)).sort();
}

/**
 * Applies every migration in `dir` not yet recorded in schema_migrations, each
 * in its own transaction, and returns the names it applied. Tables go to the
 * connection's search_path, so tests can point it at a throwaway schema.
 */
export async function runMigrations(pool: Pool, dir: string = MIGRATIONS_DIR): Promise<string[]> {
  const files = await listMigrations(dir);
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    try {
      await client.query(
        `CREATE TABLE IF NOT EXISTS schema_migrations (
           name text PRIMARY KEY,
           applied_at timestamptz NOT NULL DEFAULT now()
         )`,
      );
      const done = await client.query<{ name: string }>('SELECT name FROM schema_migrations');
      const applied = new Set(done.rows.map((row) => row.name));
      const ran: string[] = [];
      for (const file of files) {
        if (applied.has(file)) continue;
        const sql = await readFile(join(dir, file), 'utf8');
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw new Error(`migration ${file} failed: ${(error as Error).message}`, {
            cause: error,
          });
        }
        ran.push(file);
      }
      return ran;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]);
    }
  } finally {
    client.release();
  }
}
