import { randomUUID } from 'node:crypto';
import { createEmptyDocument, type CanvasDocument, type Op } from '@linkly/ir';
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

interface StoredProject {
  name: string;
  version: number;
  /** JSON text, like the Postgres json column, so callers never share objects with the store. */
  snapshot: string;
  snapshotVersion: number;
  /** ops[k] has seq k + 1. */
  ops: { op: string; inverse: string; clientId: string; batchId: string }[];
  /** batchId → version after that batch. */
  batches: Map<string, number>;
}

/** Process-local store for tests and for running without DATABASE_URL. Lost on restart. */
export class InMemoryProjectRepository implements ProjectRepository {
  private readonly projects = new Map<string, StoredProject>();

  async createProject(name: string): Promise<ProjectSummary> {
    const id = randomUUID();
    this.projects.set(id, {
      name,
      version: 0,
      snapshot: JSON.stringify(createEmptyDocument()),
      snapshotVersion: 0,
      ops: [],
      batches: new Map(),
    });
    return { id, name, version: 0 };
  }

  async getProject(id: string): Promise<ProjectState | null> {
    const project = this.projects.get(id);
    if (project === undefined) return null;
    return { id, name: project.name, version: project.version, document: current(project) };
  }

  /** No await between the version check and the write, so concurrent calls cannot interleave. */
  async appendOps(id: string, batch: OpBatch): Promise<AppendResult> {
    const shapeError = checkBatchShape(batch);
    if (shapeError !== null) return { ok: false, error: 'INVALID_BATCH', message: shapeError };
    const project = this.projects.get(id);
    if (project === undefined) return { ok: false, error: 'PROJECT_NOT_FOUND' };

    const previous = project.batches.get(batch.batchId);
    if (previous !== undefined) {
      const rows = project.ops.filter((row) => row.batchId === batch.batchId);
      const stored = {
        ops: rows.map((row) => JSON.parse(row.op) as unknown),
        inverses: rows.map((row) => JSON.parse(row.inverse) as unknown),
      };
      if (!sameBatchContent(stored, batch)) return { ok: false, error: 'BATCH_ID_REUSED' };
      return { ok: true, version: previous };
    }
    if (batch.baseVersion !== project.version) {
      return { ok: false, error: 'VERSION_CONFLICT', currentVersion: project.version };
    }
    const applied = tryApply(current(project), batch.ops);
    if (!applied.ok) return { ok: false, error: 'INVALID_OP', code: applied.code };

    batch.ops.forEach((op, i) => {
      project.ops.push({
        op: JSON.stringify(op),
        inverse: JSON.stringify(batch.inverses[i]),
        clientId: batch.clientId,
        batchId: batch.batchId,
      });
    });
    project.version += batch.ops.length;
    project.batches.set(batch.batchId, project.version);
    if (project.version - project.snapshotVersion > SNAPSHOT_INTERVAL) {
      project.snapshot = JSON.stringify(applied.doc);
      project.snapshotVersion = project.version;
    }
    return { ok: true, version: project.version };
  }

  /** Test hook: the version the stored snapshot was taken at. */
  snapshotVersionOf(id: string): number | undefined {
    return this.projects.get(id)?.snapshotVersion;
  }

  async close(): Promise<void> {}
}

function current(project: StoredProject): CanvasDocument {
  const snapshot = JSON.parse(project.snapshot) as CanvasDocument;
  const later = project.ops.slice(project.snapshotVersion).map((row) => JSON.parse(row.op) as Op);
  return replay(snapshot, later);
}
