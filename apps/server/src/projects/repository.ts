import {
  applyOps,
  OpError,
  opTypesLabel,
  type CanvasDocument,
  type Op,
  type OpErrorCode,
  type OpLogEntry,
} from '@linkly/ir';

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
  /**
   * The edits the ops belong to, in order: the first `count` ops are the first
   * edit, and so on. Absent: the whole batch is one edit (see batchEvents).
   */
  events?: BatchEvent[];
}

/** One edit (or the part of it in this batch); an edit cut across batches keeps its id. */
export interface BatchEvent {
  id: string;
  count: number;
  label: string;
}

export type AppendResult =
  | { ok: true; version: number }
  | { ok: false; error: 'PROJECT_NOT_FOUND' }
  | { ok: false; error: 'INVALID_BATCH'; message: string }
  | { ok: false; error: 'VERSION_CONFLICT'; currentVersion: number }
  | { ok: false; error: 'BATCH_ID_REUSED' }
  | { ok: false; error: 'INVALID_OP'; code: OpErrorCode };

/** Part of a project's op log, read together with the version it ends at. */
export interface OpsFrom {
  /** Seq of the project's last op; 0 for a new project. */
  headSeq: number;
  /** `inverse` undoes `op` alone, as it was sent. */
  entries: { seq: number; op: Op; inverse: Op }[];
}

/** A named copy of the document, without the document. */
export interface VersionSummary {
  id: string;
  name: string;
  /** Seq of the last op the version includes; 0 for a project without ops. */
  seq: number;
  /** When it was made, in ms. */
  createdAt: number;
}

export interface VersionState extends VersionSummary {
  doc: CanvasDocument;
}

export type CreateVersionResult =
  | { ok: true; version: VersionSummary }
  | { ok: false; error: 'PROJECT_NOT_FOUND' | 'DUPLICATE_VERSION_NAME' };

export type GetVersionResult =
  | { ok: true; version: VersionState }
  | { ok: false; error: 'PROJECT_NOT_FOUND' | 'VERSION_NOT_FOUND' };

/** Routes only know this interface; Postgres and in-memory stores both implement it. */
export interface ProjectRepository {
  createProject(name: string): Promise<ProjectSummary>;
  /** null when no project has this id. */
  getProject(id: string): Promise<ProjectState | null>;
  /**
   * Appends a batch if `baseVersion` is the current version, all or nothing.
   * A batchId already stored for this project returns that batch's version
   * again without writing (a retry), whatever its baseVersion — but only if
   * ops, inverses and events match what was stored; otherwise BATCH_ID_REUSED.
   */
  appendOps(id: string, batch: OpBatch): Promise<AppendResult>;
  /** Every stored op in seq order, as groupChangeSets reads it; null for an unknown project. */
  listOpLog(id: string): Promise<OpLogEntry[] | null>;
  /** The stored ops with seq ≥ fromSeq and their inverses, in seq order; null for an unknown project. */
  listOpsFrom(id: string, fromSeq: number): Promise<OpsFrom | null>;
  /** Seqs after which the open change set was closed, ascending; null for an unknown project. */
  listCloses(id: string): Promise<number[] | null>;
  /** Records a close after `afterSeq`; false (nothing written) when it exists or the project does not. */
  addClose(id: string, afterSeq: number): Promise<boolean>;
  /** Stores the current document whole as version `name` (unique in the project, case matters). */
  createVersion(id: string, name: string): Promise<CreateVersionResult>;
  /** The project's versions, newest first; null for an unknown project. */
  listVersions(id: string): Promise<VersionSummary[] | null>;
  getVersion(id: string, versionId: string): Promise<GetVersionResult>;
  close(): Promise<void>;
}

/** Shape checks both stores repeat, so a caller that skips the route still gets them. */
export function checkBatchShape(batch: OpBatch): string | null {
  if (batch.ops.length === 0) return 'ops must not be empty';
  if (batch.ops.length !== batch.inverses.length) {
    return `ops (${batch.ops.length}) and inverses (${batch.inverses.length}) must have the same length`;
  }
  if (batch.events !== undefined) {
    const total = batch.events.reduce((sum, event) => sum + event.count, 0);
    if (total !== batch.ops.length) {
      return `event counts add up to ${total}, not to the ${batch.ops.length} ops`;
    }
    if (new Set(batch.events.map((event) => event.id)).size !== batch.events.length) {
      return 'event ids must differ within a batch';
    }
  }
  return null;
}

/** `batch.events`, or the whole batch as one edit named by its op types. */
export function batchEvents(batch: OpBatch): BatchEvent[] {
  if (batch.events === undefined) {
    return [{ id: batch.batchId, count: batch.ops.length, label: opTypesLabel(batch.ops) }];
  }
  return batch.events.map(({ id, count, label }) => ({ id, count, label }));
}

/** The edit id and label stored with each op of `batch`, in op order. */
export function opEventRows(batch: OpBatch): { eventId: string; label: string }[] {
  return batchEvents(batch).flatMap((event) =>
    Array.from({ length: event.count }, () => ({ eventId: event.id, label: event.label })),
  );
}

/** A stored op row as the retry check and the op log read it. */
export interface StoredOpRow {
  seq: number;
  op: Op;
  inverse: Op;
  eventId: string | null;
  label: string | null;
  batchId: string;
  at: number;
}

/**
 * The events of one stored batch: runs of the same event id. Rows from before
 * events were stored (null) read like a request without `events`.
 */
function storedEvents(rows: readonly StoredOpRow[]): BatchEvent[] {
  const first = rows[0];
  if (first === undefined) return [];
  if (first.eventId === null) {
    return [
      { id: first.batchId, count: rows.length, label: opTypesLabel(rows.map((row) => row.op)) },
    ];
  }
  const events: BatchEvent[] = [];
  for (const row of rows) {
    const last = events.at(-1);
    if (last !== undefined && last.id === row.eventId) last.count += 1;
    else events.push({ id: row.eventId ?? '', count: 1, label: row.label ?? '' });
  }
  return events;
}

/** True when the stored rows of a batch hold exactly `batch`'s ops, inverses and events, in order. */
export function sameBatchContent(rows: readonly StoredOpRow[], batch: OpBatch): boolean {
  return (
    JSON.stringify(rows.map((row) => row.op)) === JSON.stringify(batch.ops) &&
    JSON.stringify(rows.map((row) => row.inverse)) === JSON.stringify(batch.inverses) &&
    JSON.stringify(storedEvents(rows)) === JSON.stringify(batchEvents(batch))
  );
}

/** A stored row as groupChangeSets reads it. */
export const toLogEntry = (row: StoredOpRow): OpLogEntry => ({
  seq: row.seq,
  op: row.op,
  eventId: row.eventId ?? `batch:${row.batchId}`,
  label: row.label,
  at: row.at,
});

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
