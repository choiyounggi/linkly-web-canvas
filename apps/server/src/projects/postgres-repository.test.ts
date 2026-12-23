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

    it('reads rows from before 002_changesets (null event_id) as one edit per batch', async () => {
      const repo = new PostgresProjectRepository(db.pool);
      const { id } = await repo.createProject('Old rows');
      const batchId = randomUUID();
      const ops = [
        { t: 'setToken' as const, name: 'a', value: { type: 'string' as const, value: 'x' } },
        { t: 'setToken' as const, name: 'b', value: { type: 'string' as const, value: 'y' } },
      ];
      const inverses = [
        { t: 'setToken' as const, name: 'a', value: null },
        { t: 'setToken' as const, name: 'b', value: null },
      ];
      await repo.appendOps(id, { baseVersion: 0, clientId: 'c', batchId, ops, inverses });
      // What an old server wrote: no event id, no label.
      await db.pool.query('UPDATE ops SET event_id = NULL, label = NULL WHERE project_id = $1', [
        id,
      ]);

      const log = await repo.listOpLog(id);
      expect(log?.map((e) => [e.seq, e.eventId, e.label])).toEqual([
        [1, `batch:${batchId}`, null],
        [2, `batch:${batchId}`, null],
      ]);
      // A retry from an old client still matches the stored batch; other events do not.
      expect(
        await repo.appendOps(id, { baseVersion: 0, clientId: 'c', batchId, ops, inverses }),
      ).toEqual({ ok: true, version: 2 });
      expect(
        await repo.appendOps(id, {
          baseVersion: 0,
          clientId: 'c',
          batchId,
          ops,
          inverses,
          events: [{ id: 'x', count: 2, label: 'x' }],
        }),
      ).toEqual({ ok: false, error: 'BATCH_ID_REUSED' });
    });

    it('deletes the versions with their project', async () => {
      const repo = new PostgresProjectRepository(db.pool);
      const gone = await repo.createProject('Gone');
      const kept = await repo.createProject('Kept');
      expect((await repo.createVersion(gone.id, 'v1')).ok).toBe(true);
      expect((await repo.createVersion(kept.id, 'v1')).ok).toBe(true);
      await db.pool.query('DELETE FROM projects WHERE id = $1', [gone.id]);
      const left = await db.pool.query<{ project_id: string }>(
        'SELECT project_id FROM versions WHERE project_id = ANY($1::uuid[])',
        [[gone.id, kept.id]],
      );
      expect(left.rows).toEqual([{ project_id: kept.id }]);
      expect(await repo.listVersions(gone.id)).toBeNull();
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
