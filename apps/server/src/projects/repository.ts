import { applyOps, OpError, type CanvasDocument, type Op, type OpErrorCode } from '@linkly/ir';

/** A snapshot is rewritten once more than this many ops follow the last one. */
export const SNAPSHOT_INTERVAL = 200;

export interface ProjectSummary {
  id: string;
  name: string;
  /** Seq of the last op applied; 0 for a new project. */
  version: number;
}

export interface ProjectState extends ProjectSummary {
  /** Snapshot with every later op replayed on top. */
  document: CanvasDocument;
}

export interface OpBatch {
  baseVersion: number;
  clientId: string;
  batchId: string;
  ops: Op[];
  /** inverses[i] undoes ops[i]; same length and order as ops. */
  inverses: Op[];
}

export type AppendResult =
  | { ok: true; version: number }
  | { ok: false; error: 'PROJECT_NOT_FOUND' }
  | { ok: false; error: 'INVALID_BATCH'; message: string }
  | { ok: false; error: 'VERSION_CONFLICT'; currentVersion: number }
  | { ok: false; error: 'BATCH_ID_REUSED' }
  | { ok: false; error: 'INVALID_OP'; code: OpErrorCode };

/** Routes only know this interface; Postgres and in-memory stores both implement it. */
export interface ProjectRepository {
  createProject(name: string): Promise<ProjectSummary>;
  /** null when no project has this id. */
  getProject(id: string): Promise<ProjectState | null>;
  /**
   * Appends a batch if `baseVersion` is the current version, all or nothing.
   * A batchId already stored for this project returns that batch's version
   * again without writing (a retry), whatever its baseVersion — but only if
   * ops and inverses match what was stored; otherwise BATCH_ID_REUSED.
   */
  appendOps(id: string, batch: OpBatch): Promise<AppendResult>;
  close(): Promise<void>;
}

/** Shape checks both stores repeat, so a caller that skips the route still gets them. */
export function checkBatchShape(batch: OpBatch): string | null {
  if (batch.ops.length === 0) return 'ops must not be empty';
  if (batch.ops.length !== batch.inverses.length) {
    return `ops (${batch.ops.length}) and inverses (${batch.inverses.length}) must have the same length`;
  }
  return null;
}

/** True when a stored batch holds exactly `batch`'s ops and inverses, in order. */
export function sameBatchContent(
  stored: { ops: readonly unknown[]; inverses: readonly unknown[] },
  batch: OpBatch,
): boolean {
  return (
    JSON.stringify(stored.ops) === JSON.stringify(batch.ops) &&
    JSON.stringify(stored.inverses) === JSON.stringify(batch.inverses)
  );
}

/** Runs the ops on `doc`; an OpError becomes a result, anything else is rethrown. */
export function tryApply(
  doc: CanvasDocument,
  ops: readonly Op[],
): { ok: true; doc: CanvasDocument } | { ok: false; code: OpErrorCode } {
  try {
    return { ok: true, doc: applyOps(doc, ops).doc };
  } catch (error) {
    if (error instanceof OpError) return { ok: false, code: error.code };
    throw error;
  }
}

/** Replays stored ops on a snapshot. A failure means the stored log is corrupt. */
export function replay(snapshot: CanvasDocument, ops: readonly Op[]): CanvasDocument {
  return applyOps(snapshot, ops).doc;
}
