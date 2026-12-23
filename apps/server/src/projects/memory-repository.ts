import { randomUUID } from 'node:crypto';
import { createEmptyDocument, type CanvasDocument, type Op, type OpLogEntry } from '@linkly/ir';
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

interface StoredOp {
  op: string;
  inverse: string;
  clientId: string;
  batchId: string;
  eventId: string;
  label: string;
  /** When it was stored, in ms by the repository's clock. */
  at: number;
}

interface StoredProject {
  name: string;
  version: number;
  /** JSON text, like the Postgres json column, so callers never share objects with the store. */
  snapshot: string;
  snapshotVersion: number;
  /** ops[k] has seq k + 1. */
  ops: StoredOp[];
  /** batchId → version after that batch. */
  batches: Map<string, number>;
  /** Seqs after which the open change set was closed, ascending. */
  closes: number[];
  /** In the order they were made; `doc` is JSON text like `snapshot`. */
  versions: { summary: VersionSummary; doc: string }[];
}

export interface InMemoryProjectRepositoryOptions {
  /** Time stamped on each stored op, in ms. Defaults to Date.now. */
  now?: () => number;
}

const rowOf = (row: StoredOp, index: number): StoredOpRow => ({
  seq: index + 1,
  op: JSON.parse(row.op) as Op,
  inverse: JSON.parse(row.inverse) as Op,
  eventId: row.eventId,
  label: row.label,
  batchId: row.batchId,
  at: row.at,
});

/** Process-local store for tests and for running without DATABASE_URL. Lost on restart. */
export class InMemoryProjectRepository implements ProjectRepository {
  private readonly projects = new Map<string, StoredProject>();
  private readonly now: () => number;

  constructor(options: InMemoryProjectRepositoryOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  async createProject(name: string): Promise<ProjectSummary> {
    const id = randomUUID();
    this.projects.set(id, {
      name,
      version: 0,
      snapshot: JSON.stringify(createEmptyDocument()),
      snapshotVersion: 0,
      ops: [],
      batches: new Map(),
      closes: [],
      versions: [],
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
      const rows = project.ops.flatMap((row, index) =>
        row.batchId === batch.batchId ? [rowOf(row, index)] : [],
      );
      if (!sameBatchContent(rows, batch)) return { ok: false, error: 'BATCH_ID_REUSED' };
      return { ok: true, version: previous };
    }
    if (batch.baseVersion !== project.version) {
      return { ok: false, error: 'VERSION_CONFLICT', currentVersion: project.version };
    }
    const applied = tryApply(current(project), batch.ops);
    if (!applied.ok) return { ok: false, error: 'INVALID_OP', code: applied.code };

    const at = this.now();
    const events = opEventRows(batch);
    batch.ops.forEach((op, i) => {
      project.ops.push({
        op: JSON.stringify(op),
        inverse: JSON.stringify(batch.inverses[i]),
        clientId: batch.clientId,
        batchId: batch.batchId,
        eventId: events[i]!.eventId,
        label: events[i]!.label,
        at,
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

  async listOpLog(id: string): Promise<OpLogEntry[] | null> {
    const project = this.projects.get(id);
    if (project === undefined) return null;
    return project.ops.map((row, index) => toLogEntry(rowOf(row, index)));
  }

  async listOpsFrom(id: string, fromSeq: number): Promise<OpsFrom | null> {
    const project = this.projects.get(id);
    if (project === undefined) return null;
    const entries = project.ops.slice(fromSeq - 1).map((row, index) => ({
      seq: fromSeq + index,
      op: JSON.parse(row.op) as Op,
      inverse: JSON.parse(row.inverse) as Op,
    }));
    return { headSeq: project.version, entries };
  }

  async listCloses(id: string): Promise<number[] | null> {
    const project = this.projects.get(id);
    return project === undefined ? null : [...project.closes];
  }

  async addClose(id: string, afterSeq: number): Promise<boolean> {
    const project = this.projects.get(id);
    if (project === undefined || project.closes.includes(afterSeq)) return false;
    project.closes = [...project.closes, afterSeq].sort((a, b) => a - b);
    return true;
  }

  async createVersion(id: string, name: string): Promise<CreateVersionResult> {
    const project = this.projects.get(id);
    if (project === undefined) return { ok: false, error: 'PROJECT_NOT_FOUND' };
    if (project.versions.some(({ summary }) => summary.name === name)) {
      return { ok: false, error: 'DUPLICATE_VERSION_NAME' };
    }
    const summary = { id: randomUUID(), name, seq: project.version, createdAt: this.now() };
    project.versions.push({ summary, doc: JSON.stringify(current(project)) });
    return { ok: true, version: { ...summary } };
  }

  async listVersions(id: string): Promise<VersionSummary[] | null> {
    const project = this.projects.get(id);
    if (project === undefined) return null;
    return project.versions.map(({ summary }) => ({ ...summary })).reverse();
  }

  async getVersion(id: string, versionId: string): Promise<GetVersionResult> {
    const project = this.projects.get(id);
    if (project === undefined) return { ok: false, error: 'PROJECT_NOT_FOUND' };
    const found = project.versions.find(({ summary }) => summary.id === versionId);
    if (found === undefined) return { ok: false, error: 'VERSION_NOT_FOUND' };
    return {
      ok: true,
      version: { ...found.summary, doc: JSON.parse(found.doc) as CanvasDocument },
    };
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
