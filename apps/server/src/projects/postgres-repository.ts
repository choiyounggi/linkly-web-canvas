import { randomUUID } from 'node:crypto';
import { createEmptyDocument, type CanvasDocument, type Op } from '@linkly/ir';
import type { Pool, PoolClient } from 'pg';
import {
  checkBatchShape,
  replay,
  sameBatchContent,
  SNAPSHOT_INTERVAL,
  tryApply,
  type AppendResult,
  type OpBatch,
  type ProjectRepository,
  type ProjectState,
  type ProjectSummary,
} from './repository';

interface DocumentRow {
  version: string;
  snapshot: CanvasDocument;
  snapshot_version: string;
}

/**
 * Stores each project as documents.snapshot plus the ops after it. JSON goes in
 * as text (JSON.stringify) and comes back through JSON.parse, so key order survives.
 */
export class PostgresProjectRepository implements ProjectRepository {
  constructor(
    private readonly pool: Pool,
    private readonly ownsPool = false,
  ) {}

  async createProject(name: string): Promise<ProjectSummary> {
    const id = randomUUID();
    await this.transaction(async (client) => {
      await client.query('INSERT INTO projects (id, name) VALUES ($1, $2)', [id, name]);
      await client.query(
        `INSERT INTO documents (project_id, version, snapshot, snapshot_version)
         VALUES ($1, 0, $2, 0)`,
        [id, JSON.stringify(createEmptyDocument())],
      );
    });
    return { id, name, version: 0 };
  }

  async getProject(id: string): Promise<ProjectState | null> {
    const found = await this.pool.query<DocumentRow & { name: string }>(
      `SELECT p.name, d.version, d.snapshot, d.snapshot_version
         FROM projects p JOIN documents d ON d.project_id = p.id
        WHERE p.id = $1`,
      [id],
    );
    const row = found.rows[0];
    if (row === undefined) return null;
    const version = Number(row.version);
    // Ops are never changed once written, so bounding by the version read above
    // gives a consistent document even if a batch commits in between.
    const document = await this.documentAt(this.pool, id, row, version);
    return { id, name: row.name, version, document };
  }

  async appendOps(id: string, batch: OpBatch): Promise<AppendResult> {
    const shapeError = checkBatchShape(batch);
    if (shapeError !== null) return { ok: false, error: 'INVALID_BATCH', message: shapeError };

    return this.transaction(async (client): Promise<AppendResult> => {
      const locked = await client.query<DocumentRow>(
        `SELECT version, snapshot, snapshot_version FROM documents
          WHERE project_id = $1 FOR UPDATE`,
        [id],
      );
      const row = locked.rows[0];
      if (row === undefined) return { ok: false, error: 'PROJECT_NOT_FOUND' };

      // Read under the row lock above, so no batch can be added while comparing.
      const previous = await client.query<{ seq: string; op: Op; inverse: Op }>(
        'SELECT seq, op, inverse FROM ops WHERE project_id = $1 AND batch_id = $2 ORDER BY seq',
        [id, batch.batchId],
      );
      const last = previous.rows.at(-1);
      if (last !== undefined) {
        const stored = {
          ops: previous.rows.map((r) => r.op),
          inverses: previous.rows.map((r) => r.inverse),
        };
        if (!sameBatchContent(stored, batch)) return { ok: false, error: 'BATCH_ID_REUSED' };
        return { ok: true, version: Number(last.seq) };
      }

      const version = Number(row.version);
      if (batch.baseVersion !== version) {
        return { ok: false, error: 'VERSION_CONFLICT', currentVersion: version };
      }
      const applied = tryApply(await this.documentAt(client, id, row, version), batch.ops);
      if (!applied.ok) return { ok: false, error: 'INVALID_OP', code: applied.code };

      const next = version + batch.ops.length;
      await client.query(
        `INSERT INTO ops (project_id, seq, op, inverse, client_id, batch_id)
         SELECT $1, $2::bigint + t.ord, t.op, t.inverse, $3, $4
           FROM unnest($5::json[], $6::json[]) WITH ORDINALITY AS t(op, inverse, ord)`,
        [
          id,
          version,
          batch.clientId,
          batch.batchId,
          batch.ops.map((op) => JSON.stringify(op)),
          batch.inverses.map((op) => JSON.stringify(op)),
        ],
      );
      if (next - Number(row.snapshot_version) > SNAPSHOT_INTERVAL) {
        await client.query(
          `UPDATE documents SET version = $2, snapshot = $3, snapshot_version = $2,
                  updated_at = now()
            WHERE project_id = $1`,
          [id, next, JSON.stringify(applied.doc)],
        );
      } else {
        await client.query(
          'UPDATE documents SET version = $2, updated_at = now() WHERE project_id = $1',
          [id, next],
        );
      }
      await client.query('UPDATE projects SET updated_at = now() WHERE id = $1', [id]);
      return { ok: true, version: next };
    });
  }

  /** Test hook: the version the stored snapshot was taken at. */
  async snapshotVersionOf(id: string): Promise<number | undefined> {
    const found = await this.pool.query<{ snapshot_version: string }>(
      'SELECT snapshot_version FROM documents WHERE project_id = $1',
      [id],
    );
    const row = found.rows[0];
    return row === undefined ? undefined : Number(row.snapshot_version);
  }

  async close(): Promise<void> {
    if (this.ownsPool) await this.pool.end();
  }

  private async documentAt(
    db: Pool | PoolClient,
    id: string,
    row: DocumentRow,
    version: number,
  ): Promise<CanvasDocument> {
    const later = await db.query<{ op: Op }>(
      `SELECT op FROM ops WHERE project_id = $1 AND seq > $2 AND seq <= $3 ORDER BY seq`,
      [id, row.snapshot_version, version],
    );
    return replay(
      row.snapshot,
      later.rows.map((r) => r.op),
    );
  }

  /** Commits what `work` returns; rolls back if it throws. */
  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch((rollbackError: Error) => {
        broken = rollbackError;
      });
      throw error;
    } finally {
      // A connection that could not roll back is destroyed instead of reused.
      client.release(broken);
    }
  }
}
