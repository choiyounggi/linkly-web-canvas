import { randomUUID } from 'node:crypto';
import { createEmptyDocument, type CanvasDocument, type Op, type OpLogEntry } from '@linkly/ir';
import type { Pool, PoolClient } from 'pg';
import {
  checkBatchShape,
  opEventRows,
  replay,
  sameBatchContent,
  SNAPSHOT_INTERVAL,
  toLogEntry,
  tryApply,
  type AppendResult,
  type CreateVersionResult,
  type GetVersionResult,
  type OpBatch,
  type OpsFrom,
  type ProjectRepository,
  type ProjectState,
  type ProjectSummary,
  type StoredOpRow,
  type VersionSummary,
} from './repository';

interface DocumentRow {
  version: string;
  snapshot: CanvasDocument;
  snapshot_version: string;
}

interface OpRow {
  seq: string;
  op: Op;
  inverse: Op;
  event_id: string | null;
  label: string | null;
  batch_id: string;
  created_at: Date;
}

interface VersionRow {
  id: string;
  name: string;
  seq: string;
  created_at: Date;
}

const versionSummary = (row: VersionRow): VersionSummary => ({
  id: row.id,
  name: row.name,
  seq: Number(row.seq),
  createdAt: row.created_at.getTime(),
});

const OP_ROW_COLUMNS = 'seq, op, inverse, event_id, label, batch_id, created_at';

const storedRow = (row: OpRow): StoredOpRow => ({
  seq: Number(row.seq),
  op: row.op,
  inverse: row.inverse,
  eventId: row.event_id,
  label: row.label,
  batchId: row.batch_id,
  at: row.created_at.getTime(),
});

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
      const previous = await client.query<OpRow>(
        `SELECT ${OP_ROW_COLUMNS} FROM ops WHERE project_id = $1 AND batch_id = $2 ORDER BY seq`,
        [id, batch.batchId],
      );
      const last = previous.rows.at(-1);
      if (last !== undefined) {
        if (!sameBatchContent(previous.rows.map(storedRow), batch)) {
          return { ok: false, error: 'BATCH_ID_REUSED' };
        }
        return { ok: true, version: Number(last.seq) };
      }

      const version = Number(row.version);
      if (batch.baseVersion !== version) {
        return { ok: false, error: 'VERSION_CONFLICT', currentVersion: version };
      }
      const applied = tryApply(await this.documentAt(client, id, row, version), batch.ops);
      if (!applied.ok) return { ok: false, error: 'INVALID_OP', code: applied.code };

      const next = version + batch.ops.length;
      const events = opEventRows(batch);
      await client.query(
        `INSERT INTO ops (project_id, seq, op, inverse, client_id, batch_id, event_id, label)
         SELECT $1, $2::bigint + t.ord, t.op, t.inverse, $3, $4, t.event_id, t.label
           FROM unnest($5::json[], $6::json[], $7::text[], $8::text[])
                WITH ORDINALITY AS t(op, inverse, event_id, label, ord)`,
        [
          id,
          version,
          batch.clientId,
          batch.batchId,
          batch.ops.map((op) => JSON.stringify(op)),
          batch.inverses.map((op) => JSON.stringify(op)),
          events.map((event) => event.eventId),
          events.map((event) => event.label),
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

  async listOpLog(id: string): Promise<OpLogEntry[] | null> {
    // One statement, so the project check and the rows come from the same snapshot;
    // a project without ops gives one row of nulls.
    const found = await this.pool.query<OpRow | { seq: null }>(
      `SELECT o.seq, o.op, o.inverse, o.event_id, o.label, o.batch_id, o.created_at
         FROM projects p LEFT JOIN ops o ON o.project_id = p.id
        WHERE p.id = $1
        ORDER BY o.seq`,
      [id],
    );
    if (found.rows.length === 0) return null;
    return found.rows.flatMap((row) => (row.seq === null ? [] : [toLogEntry(storedRow(row))]));
  }

  async listOpsFrom(id: string, fromSeq: number): Promise<OpsFrom | null> {
    // One statement, so the version and the rows come from the same snapshot;
    // a project without such ops gives one row with a null seq.
    const found = await this.pool.query<
      { version: string } & ({ seq: string; op: Op; inverse: Op } | { seq: null })
    >(
      `SELECT d.version, o.seq, o.op, o.inverse
         FROM documents d LEFT JOIN ops o ON o.project_id = d.project_id AND o.seq >= $2
        WHERE d.project_id = $1
        ORDER BY o.seq`,
      [id, fromSeq],
    );
    const first = found.rows[0];
    if (first === undefined) return null;
    const entries = found.rows.flatMap((row) =>
      row.seq === null ? [] : [{ seq: Number(row.seq), op: row.op, inverse: row.inverse }],
    );
    return { headSeq: Number(first.version), entries };
  }

  async listCloses(id: string): Promise<number[] | null> {
    const found = await this.pool.query<{ after_seq: string | null }>(
      `SELECT c.after_seq FROM projects p
         LEFT JOIN changeset_closes c ON c.project_id = p.id
        WHERE p.id = $1
        ORDER BY c.after_seq`,
      [id],
    );
    if (found.rows.length === 0) return null;
    return found.rows.flatMap((row) => (row.after_seq === null ? [] : [Number(row.after_seq)]));
  }

  async addClose(id: string, afterSeq: number): Promise<boolean> {
    const inserted = await this.pool.query(
      `INSERT INTO changeset_closes (project_id, after_seq)
       SELECT id, $2 FROM projects WHERE id = $1
       ON CONFLICT DO NOTHING`,
      [id, afterSeq],
    );
    return inserted.rowCount === 1;
  }

  async createVersion(id: string, name: string): Promise<CreateVersionResult> {
    return this.transaction(async (client): Promise<CreateVersionResult> => {
      // The lock keeps the project (and its version) in place until the row is written.
      const locked = await client.query<DocumentRow>(
        `SELECT version, snapshot, snapshot_version FROM documents
          WHERE project_id = $1 FOR UPDATE`,
        [id],
      );
      const row = locked.rows[0];
      if (row === undefined) return { ok: false, error: 'PROJECT_NOT_FOUND' };
      const seq = Number(row.version);
      const doc = await this.documentAt(client, id, row, seq);
      const inserted = await client.query<VersionRow>(
        `INSERT INTO versions (id, project_id, name, seq, doc) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (project_id, name) DO NOTHING
         RETURNING id, name, seq, created_at`,
        [randomUUID(), id, name, seq, JSON.stringify(doc)],
      );
      const created = inserted.rows[0];
      if (created === undefined) return { ok: false, error: 'DUPLICATE_VERSION_NAME' };
      return { ok: true, version: versionSummary(created) };
    });
  }

  async listVersions(id: string): Promise<VersionSummary[] | null> {
    // One row of nulls for a project without versions.
    const found = await this.pool.query<VersionRow | { id: null }>(
      `SELECT v.id, v.name, v.seq, v.created_at
         FROM projects p LEFT JOIN versions v ON v.project_id = p.id
        WHERE p.id = $1
        ORDER BY v.created_at DESC, v.seq DESC`,
      [id],
    );
    if (found.rows.length === 0) return null;
    return found.rows.flatMap((row) => (row.id === null ? [] : [versionSummary(row)]));
  }

  async getVersion(id: string, versionId: string): Promise<GetVersionResult> {
    const found = await this.pool.query<(VersionRow & { doc: CanvasDocument }) | { id: null }>(
      `SELECT v.id, v.name, v.seq, v.created_at, v.doc
         FROM projects p LEFT JOIN versions v ON v.project_id = p.id AND v.id = $2
        WHERE p.id = $1`,
      [id, versionId],
    );
    const row = found.rows[0];
    if (row === undefined) return { ok: false, error: 'PROJECT_NOT_FOUND' };
    if (row.id === null) return { ok: false, error: 'VERSION_NOT_FOUND' };
    return { ok: true, version: { ...versionSummary(row), doc: row.doc } };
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
