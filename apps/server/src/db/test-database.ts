// Test helper: a throwaway Postgres schema per test file. Not used by the server.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, it } from 'vitest';
import { runMigrations } from './migrate';

/** Set to run the Postgres tests, e.g. postgres://linkly:linkly_dev_password@localhost:5432/linkly */
export const TEST_DATABASE_URL = process.env['TEST_DATABASE_URL']?.trim() || undefined;

/**
 * Without TEST_DATABASE_URL, adds one test that prints why the Postgres tests
 * in this file are skipped (vitest drops console output from skipped suites).
 */
export function reportSkippedPostgresTests(file: string): void {
  it.runIf(TEST_DATABASE_URL === undefined)('Postgres tests skipped: no TEST_DATABASE_URL', () => {
    console.log(`TEST_DATABASE_URL is not set: skipping the Postgres tests in ${file}.`);
    expect(TEST_DATABASE_URL).toBeUndefined();
  });
}

export interface TestDatabase {
  pool: pg.Pool;
  schema: string;
  /** Empties every project table. */
  truncate(): Promise<void>;
  /** Drops the schema and closes the pool. */
  dispose(): Promise<void>;
}

/** Creates schema `test_<random>`; every pooled connection uses it as search_path. */
export async function createTestDatabase(
  url: string,
  options: { migrate?: boolean } = {},
): Promise<TestDatabase> {
  const schema = `test_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
  } finally {
    await admin.end();
  }
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  if (options.migrate ?? true) await runMigrations(pool);
  return {
    pool,
    schema,
    truncate: async () => {
      await pool.query('TRUNCATE projects, documents, ops, changeset_closes, versions');
    },
    dispose: async () => {
      // Only ever the random schema created above.
      await pool.query(`DROP SCHEMA ${schema} CASCADE`);
      await pool.end();
    },
  };
}
