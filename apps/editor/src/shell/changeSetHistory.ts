// One change set of the 기록 tab: the document before and after it, what later
// sets it conflicts with, and undoing it alone. No React here.
import {
  applyOps,
  BUILTIN_PACK_ID,
  OpError,
  type CanvasDocument,
  type ChangeImpact,
  type ChangeSet,
  type NodeId,
  type Op,
  type OpErrorCode,
} from '@linkly/ir';
import { nodeLabel } from '../model/nodeModel';
import { ChangeSetRequestError, type OpLogRow, type Persistence } from '../persistence';
import { editedDoc, type EditorStore } from '../store';
import { VIEWING_BLOCKED } from './editingAllowed';

export const CHANGED_ELSEWHERE = '다른 곳에서 바뀌었습니다. 다시 불러오세요';
export const HISTORY_NOT_SAVED = '저장이 끝나지 않았습니다. 저장된 뒤 다시 시도하세요';
export const CHANGED_MEANWHILE = '확인하는 사이에 문서가 바뀌었습니다. 다시 시도하세요';
export const EDIT_IN_PROGRESS = '진행 중인 편집이 있습니다. 끝낸 뒤 다시 시도하세요';
export const REVERT_NOT_SAVED = '되돌렸지만 아직 저장하지 못했습니다. 저장 상태를 확인하세요';
/** The revert is in the document, but not alone in a closed set. */
export const REVERT_NOT_CLOSED =
  '되돌렸지만 묶음을 닫지 못했습니다. 다음 편집이 같은 묶음에 들어갈 수 있습니다';
export const NOTHING_REVERTED = '이미 되돌려진 상태라 바뀐 것이 없습니다';

export const IMPACT_LABELS = [
  ['nodes', '노드'],
  ['components', '컴포넌트'],
  ['tokens', '토큰'],
  ['packs', '팩'],
] as const;

export type Failure = { ok: false; reason: string };
const fail = (reason: string): Failure => ({ ok: false, reason });

/** The part of a change set the functions here need. */
type SeqRange = Pick<ChangeSet, 'firstSeq' | 'lastSeq'>;

const OP_REASONS: Partial<Record<OpErrorCode, string>> = {
  NODE_NOT_FOUND: '고칠 노드가 지워지고 없습니다',
  PARENT_NOT_FOUND: '노드를 다시 넣을 부모가 지워지고 없습니다',
  INDEX_OUT_OF_RANGE: '노드를 다시 넣을 자리가 없습니다',
  DUPLICATE_ID: '다시 넣을 노드가 이미 있습니다',
  TOKEN_NOT_FOUND: '쓰던 토큰이 지워지고 없습니다',
  TOKEN_IN_USE: '이후에 이 토큰을 쓰는 곳이 생겼습니다',
  COMPONENT_IN_USE: '이후에 이 컴포넌트를 쓰는 곳이 생겼습니다',
  PACK_IN_USE: '이후에 이 팩을 쓰는 곳이 생겼습니다',
};

/** Why something here failed, as the user reads it. */
export function failureReason(error: unknown): string {
  if (error instanceof ChangeSetRequestError) return error.reason;
  if (error instanceof OpError) return OP_REASONS[error.code] ?? error.message;
  return error instanceof Error ? error.message : String(error);
}

/** What undoes the set alone: its rows' inverses, last op first. */
export const revertOps = (entries: readonly OpLogRow[], set: SeqRange): Op[] =>
  entries
    .filter((row) => row.seq >= set.firstSeq && row.seq <= set.lastSeq)
    .map((row) => row.inverse)
    .reverse();

export type ChangeSetDocs = { ok: true; before: CanvasDocument; after: CanvasDocument } | Failure;

/**
 * The documents right before and right after `set`: `head` (the current one)
 * with every later op undone, then the set's own. `entries` are the rows from
 * `set.firstSeq` to the head, in seq order.
 */
export function changeSetDocs(
  head: CanvasDocument,
  entries: readonly OpLogRow[],
  set: SeqRange,
): ChangeSetDocs {
  const later = { firstSeq: set.lastSeq + 1, lastSeq: Infinity };
  try {
    const after = applyOps(head, revertOps(entries, later)).doc;
    const before = applyOps(after, revertOps(entries, set)).doc;
    return { ok: true, before, after };
  } catch (error) {
    if (error instanceof OpError) return fail(failureReason(error));
    throw error;
  }
}

/** A later change set and what both it and the set being reverted touched. */
export interface ChangeConflict {
  set: ChangeSet;
  shared: ChangeImpact;
}

/** The sets after `set` that touched something `set` touched, in the order of `sets`. */
export function findConflicts(set: ChangeSet, sets: readonly ChangeSet[]): ChangeConflict[] {
  return sets
    .filter((other) => other.firstSeq > set.lastSeq)
    .map((other) => {
      const both = (key: keyof ChangeImpact) => {
        const touched = new Set(other.impact[key]);
        return set.impact[key].filter((id) => touched.has(id));
      };
      const shared: ChangeImpact = {
        nodes: both('nodes'),
        components: both('components'),
        tokens: both('tokens'),
        packs: both('packs'),
      };
      return { set: other, shared };
    })
    .filter(({ shared }) => Object.values(shared).some((ids: string[]) => ids.length > 0));
}

export interface ImpactTarget {
  /** Unique in the list. */
  key: string;
  kind: string;
  name: string;
  /** The current document no longer has it. */
  missing: boolean;
}

/**
 * `impact` as named things: a node by its layer name, a component by its name.
 * What `doc` lacks is named from `past` (documents that may still have it),
 * else by its id.
 */
export function impactTargets(
  impact: ChangeImpact,
  doc: CanvasDocument,
  past: readonly CanvasDocument[] = [],
): ImpactTarget[] {
  const nameIn = (from: CanvasDocument, key: keyof ChangeImpact, id: string) => {
    switch (key) {
      case 'nodes':
        return Object.hasOwn(from.nodes, id)
          ? nodeLabel(from.nodes[id]!, from.components)
          : undefined;
      case 'components':
        return Object.hasOwn(from.components, id) ? from.components[id]!.name : undefined;
      case 'tokens':
        return Object.hasOwn(from.tokens, id) ? id : undefined;
      case 'packs':
        return id === BUILTIN_PACK_ID || Object.hasOwn(from.packs ?? {}, id) ? id : undefined;
    }
  };
  return IMPACT_LABELS.flatMap(([key, kind]) =>
    impact[key].map((id) => {
      const current = nameIn(doc, key, id);
      const name =
        current ?? past.map((each) => nameIn(each, key, id)).find((found) => found !== undefined);
      return { key: `${key}:${id}`, kind, name: name ?? id, missing: current === undefined };
    }),
  );
}

/** Everything the detail screen and the revert need about one set, read at one version. */
export interface LoadedChangeSet {
  /** As the server has it now: an open set may have grown since it was listed. */
  set: ChangeSet;
  /** The server version all of this was read at. */
  version: number;
  before: CanvasDocument;
  after: CanvasDocument;
  /** Undoes the set on the current document. */
  revert: Op[];
  conflicts: ChangeConflict[];
}

/** Reads to try while the user's own edits keep being saved in between. */
export const LOAD_TRIES = 3;

/**
 * Saves what is unsaved, then reads the set whose first op is `firstSeq` and
 * rebuilds its documents. Fails when the server's log does not end where this
 * editor's document does.
 */
export async function loadChangeSet(
  persistence: Persistence,
  editor: EditorStore,
  firstSeq: number,
): Promise<{ ok: true; loaded: LoadedChangeSet } | Failure> {
  for (let tries = 1; ; tries++) {
    if (!(await persistence.flush())) return fail(HISTORY_NOT_SAVED);
    // Read together, right after the flush: this document is the server's at `version`.
    const version = persistence.getState().serverVersion;
    const { transaction } = editor.getState();
    // Not a past version shown meanwhile: the log leads to the edited document.
    const doc = editedDoc(editor.getState());
    try {
      const sets = await persistence.listChangeSets();
      const { headSeq, entries } = await persistence.listOps(firstSeq);
      if (headSeq !== version) {
        const ownEdit =
          persistence.hasUnsavedChanges() || persistence.getState().serverVersion !== version;
        if (ownEdit && tries < LOAD_TRIES) continue;
        return fail(CHANGED_ELSEWHERE);
      }
      const set = sets.find((each) => each.firstSeq === firstSeq);
      if (set === undefined) return fail(CHANGED_ELSEWHERE);
      // A drag's steps are in the document but not on the server until it ends.
      const head = transaction === null ? doc : applyOps(doc, transaction.inverses).doc;
      const docs = changeSetDocs(head, entries, set);
      if (!docs.ok) return docs;
      return {
        ok: true,
        loaded: {
          set,
          version,
          before: docs.before,
          after: docs.after,
          revert: revertOps(entries, set),
          conflicts: findConflicts(set, sets),
        },
      };
    } catch (error) {
      if (error instanceof ChangeSetRequestError || error instanceof OpError) {
        return fail(failureReason(error));
      }
      throw error;
    }
  }
}

/**
 * Tries the revert on `doc` without changing it: the nodes that would go with
 * it although the set never touched them (a child a later set put into a frame
 * this set added), or why it cannot be applied.
 */
export function tryRevert(
  doc: CanvasDocument,
  { set, revert }: Pick<LoadedChangeSet, 'set' | 'revert'>,
): { ok: true; alsoRemoved: NodeId[] } | Failure {
  try {
    const { nodes } = applyOps(doc, revert).doc;
    const own = new Set(set.impact.nodes);
    const alsoRemoved = Object.keys(doc.nodes).filter(
      (id) => !Object.hasOwn(nodes, id) && !own.has(id),
    );
    return { ok: true, alsoRemoved };
  } catch (error) {
    if (error instanceof OpError) return fail(failureReason(error));
    throw error;
  }
}

export const revertLabel = (set: Pick<ChangeSet, 'name'>): string => `되돌리기: ${set.name}`;

/** `note`: the revert is done, but something about it is worth telling. */
export type RevertResult = { ok: true; note: string | null } | Failure;

/**
 * Undoes the set with one dispatch, in a change set of its own: the open set is
 * closed before it and the new one after it. Call it only once the user has
 * confirmed `loaded` (its conflicts too); on a failure the document is as it was.
 */
export async function revertChangeSet(
  persistence: Persistence,
  editor: EditorStore,
  loaded: LoadedChangeSet,
): Promise<RevertResult> {
  if (!(await persistence.flush())) return fail(HISTORY_NOT_SAVED);
  /** Why the document is no longer the one the user confirmed, or null. */
  const blocked = (): Failure | null => {
    if (editor.getState().viewing !== null) return fail(VIEWING_BLOCKED);
    // Inside a transaction the dispatch would become part of that edit.
    if (editor.getState().transaction !== null) return fail(EDIT_IN_PROGRESS);
    const moved =
      persistence.hasUnsavedChanges() || persistence.getState().serverVersion !== loaded.version;
    return moved ? fail(CHANGED_MEANWHILE) : null;
  };
  const before = blocked();
  if (before !== null) return before;
  try {
    // Closes nothing when the newest set is already closed.
    await persistence.closeChangeSet();
  } catch (error) {
    return fail(`진행 중인 묶음을 닫지 못했습니다(${failureReason(error)})`);
  }
  // Again: an edit may have come in while the close was on its way.
  const meanwhile = blocked();
  if (meanwhile !== null) return meanwhile;
  const { doc, dispatch } = editor.getState();
  const result = dispatch(loaded.revert, { label: revertLabel(loaded.set) });
  if (!result.ok) return fail(failureReason(result.error));
  if (editor.getState().doc === doc) return { ok: true, note: NOTHING_REVERTED };
  if (!(await persistence.flush())) return { ok: true, note: REVERT_NOT_SAVED };
  try {
    await persistence.closeChangeSet();
  } catch {
    return { ok: true, note: REVERT_NOT_CLOSED };
  }
  return { ok: true, note: null };
}
