import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listMigrations, MIGRATIONS_DIR, runMigrations } from './migrate';
import {
  createTestDatabase,
  reportSkippedPostgresTests,
  TEST_DATABASE_URL,
  type TestDatabase,
} from './test-database';

const BAD_DIR = fileURLToPath(new URL('../../test-fixtures/migrations-bad', import.meta.url));

const MIGRATIONS = ['001_init.sql', '002_changesets.sql', '003_versions.sql'];

describe('listMigrations', () => {
  it('lists the real migrations in order', async () => {
    expect(await listMigrations(MIGRATIONS_DIR)).toEqual(MIGRATIONS);
  });

  it('skips files that are not NNN_name.sql', async () => {
    expect(await listMigrations(BAD_DIR)).toEqual(['001_bad.sql']);
  });

  it('rejects a folder that does not exist', async () => {
    await expect(listMigrations(`${BAD_DIR}/missing`)).rejects.toThrow(/ENOENT/);
  });
});

reportSkippedPostgresTests('migrate.test.ts');

describe.skipIf(TEST_DATABASE_URL === undefined)('runMigrations (Postgres)', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase(TEST_DATABASE_URL as string, { migrate: false });
  });

  afterAll(async () => {
    await db?.dispose();
  });

  it('applies each migration once and records it', async () => {
    expect(await runMigrations(db.pool)).toEqual(MIGRATIONS);
    expect(await runMigrations(db.pool)).toEqual([]);
    const recorded = await db.pool.query<{ name: string }>(
      'SELECT name FROM schema_migrations ORDER BY name',
    );
    expect(recorded.rows).toEqual(MIGRATIONS.map((name) => ({ name })));
  });

  it('rolls a failing migration back entirely and does not record it', async () => {
    await expect(runMigrations(db.pool, BAD_DIR)).rejects.toThrow('migration 001_bad.sql failed');
    const table = await db.pool.query(
      `SELECT 1 FROM information_schema.tables
        WHERE table_schema = $1 AND table_name = 'created_before_failure'`,
      [db.schema],
    );
    expect(table.rowCount).toBe(0);
    const recorded = await db.pool.query('SELECT 1 FROM schema_migrations WHERE name = $1', [
      '001_bad.sql',
    ]);
    expect(recorded.rowCount).toBe(0);
  });
});
