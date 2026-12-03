import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  reportSkippedPostgresTests,
  TEST_DATABASE_URL,
  type TestDatabase,
} from '../db/test-database';
import { PostgresProjectRepository } from './postgres-repository';
import { describeRepositoryContract } from './repository.contract';

reportSkippedPostgresTests('postgres-repository.test.ts');

describe.skipIf(TEST_DATABASE_URL === undefined)('Postgres', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase(TEST_DATABASE_URL as string);
  });

  afterAll(async () => {
    await db?.dispose();
  });

  describeRepositoryContract('postgres', async () => {
    await db.truncate();
    const repository = new PostgresProjectRepository(db.pool);
    return { repository, snapshotVersionOf: (id) => repository.snapshotVersionOf(id) };
  });

  describe('PostgresProjectRepository', () => {
    it('keeps object key order in the stored json columns', async () => {
      const repo = new PostgresProjectRepository(db.pool);
      const { id } = await repo.createProject('Order');
      const op = { t: 'setToken' as const, name: 'zz.long', value: null };
      await repo.appendOps(id, {
        baseVersion: 0,
        clientId: 'c',
        batchId: randomUUID(),
        ops: [{ t: 'setToken', name: 'zz.long', value: { type: 'number', value: 1, unit: 'px' } }],
        inverses: [op],
      });
      const stored = await db.pool.query<{ op: string; inverse: string; client_id: string }>(
        'SELECT op::text AS op, inverse::text AS inverse, client_id FROM ops WHERE project_id = $1',
        [id],
      );
      expect(stored.rows).toEqual([
        {
          op: '{"t":"setToken","name":"zz.long","value":{"type":"number","value":1,"unit":"px"}}',
          inverse: JSON.stringify(op),
          client_id: 'c',
        },
      ]);
    });

    it('throws for a batchId that is not a uuid (the route rejects it first)', async () => {
      const repo = new PostgresProjectRepository(db.pool);
      const { id } = await repo.createProject('Bad batch');
      await expect(
        repo.appendOps(id, {
          baseVersion: 0,
          clientId: 'c',
          batchId: 'not-a-uuid',
          ops: [{ t: 'setToken', name: 'a', value: null }],
          inverses: [{ t: 'setToken', name: 'a', value: null }],
        }),
      ).rejects.toThrow(/uuid/);
      expect((await repo.getProject(id))?.version).toBe(0);
    });

    it('has no snapshot version for an unknown id, and close() leaves a shared pool open', async () => {
      const repo = new PostgresProjectRepository(db.pool);
      expect(await repo.snapshotVersionOf(randomUUID())).toBeUndefined();
      await repo.close();
      const alive = await db.pool.query<{ one: number }>('SELECT 1 AS one');
      expect(alive.rows[0]?.one).toBe(1);
    });
  });
});
