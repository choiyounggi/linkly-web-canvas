// The editor's single source of truth. Every edit is an IR op that goes
// through dispatch; undo, redo, drag transactions, the canvas runtime and
// saving (through subscribeOps) all branch off here.
import {
  applyOps,
  createEmptyDocument,
  OpError,
  type Breakpoint,
  type CanvasDocument,
  type InteractionState,
  type NodeId,
  type Op,
} from '@linkly/ir';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { buildParentIndex, updateParentIndexForOps } from './parentIndex';

/** Oldest entries are dropped once the undo stack would grow past this. */
export const UNDO_LIMIT = 500;

/**
 * What the canvas, layers and code tab show and edit: the first page, or the
 * tree of one local component (its original, edited in place of the page).
 */
export type Surface = { kind: 'page' } | { kind: 'component'; id: string };

export const PAGE_SURFACE: Surface = { kind: 'page' };

const sameSurface = (a: Surface, b: Surface): boolean =>
  a.kind === 'page' ? b.kind === 'page' : b.kind === 'component' && a.id === b.id;

/** `surface` when `doc` still has it; the page when its component is gone. */
export const surfaceIn = (doc: CanvasDocument, surface: Surface): Surface =>
  surface.kind === 'component' && !Object.hasOwn(doc.components, surface.id)
    ? PAGE_SURFACE
    : surface;

/** Axis name → option: the variant of the shown original the inspector edits and the canvas shows. */
export type VariantTarget = Readonly<Record<string, string>>;

/**
 * What is left of `target` on `surface` of `doc`: only the axes the shown
 * component still has with options it still has; null when nothing is left
 * or a page is shown. `writeAxis` stays when it is left, else it becomes the
 * last axis left (the one chosen most recently). The same objects when
 * nothing changed.
 */
export function keptVariantTarget(
  doc: CanvasDocument,
  surface: Surface,
  target: VariantTarget | null,
  writeAxis: string | null,
): { variantTarget: VariantTarget | null; variantWriteAxis: string | null } {
  if (target === null) return { variantTarget: null, variantWriteAxis: null };
  const shown = surfaceIn(doc, surface);
  const axes = shown.kind === 'component' ? (doc.components[shown.id]?.variants ?? []) : [];
  const kept = Object.entries(target).filter(([axis, option]) =>
    axes.some((def) => def.name === axis && def.options.includes(option)),
  );
  if (kept.length === 0) return { variantTarget: null, variantWriteAxis: null };
  const variantTarget =
    kept.length === Object.keys(target).length ? target : Object.fromEntries(kept);
  const variantWriteAxis =
    writeAxis !== null && Object.hasOwn(variantTarget, writeAxis)
      ? writeAxis
      : (kept.at(-1) as [string, string])[0];
  return { variantTarget, variantWriteAxis };
}

/** The root node `surface` shows: the component's root, else the first page's. Null with no page. */
export function surfaceRootId(doc: CanvasDocument, surface: Surface): NodeId | null {
  const shown = surfaceIn(doc, surface);
  if (shown.kind === 'component') return doc.components[shown.id]!.root;
  return Object.values(doc.pages)[0]?.root ?? null;
}

export interface HistoryEntry {
  label: string;
  /** Applied in order to redo. */
  ops: Op[];
  /** Already reversed: applied in order to undo. */
  inverses: Op[];
  /** Where the edit was made: undo and redo show it again. */
  surface: Surface;
}

/** A transaction in progress; same shape as the entry commit will make. */
export type Transaction = HistoryEntry;

export type StoreErrorCode =
  | 'TRANSACTION_ACTIVE'
  | 'NO_TRANSACTION'
  | 'NOTHING_TO_UNDO'
  | 'NOTHING_TO_REDO'
  /** A past version is shown (enterVersion): nothing changes the document. */
  | 'VIEWING_VERSION';

/** The past version shown read-only, and what exitVersion brings back. */
export interface VersionView {
  version: { id: string; name: string; seq: number };
  editing: Pick<
    EditorState,
    'doc' | 'surface' | 'interactionState' | 'variantTarget' | 'variantWriteAxis'
  >;
}

export type StoreResult = { ok: true } | { ok: false; error: OpError | StoreErrorCode };

/**
 * 'commit' repeats a transaction's ops as one event when it is committed (the
 * doc does not change then: each op already went out as a 'dispatch' event).
 */
export type OpSource = 'dispatch' | 'undo' | 'redo' | 'cancel' | 'commit';

export interface OpEvent {
  /** The ops that were applied, in order. */
  ops: Op[];
  /** Already reversed: applying them in order undoes `ops`. */
  inverses: Op[];
  source: OpSource;
  /** docVersion after the ops were applied (for 'commit', the current one). */
  docVersion: number;
  /**
   * The edit's name, which the server keeps with its ops: dispatch's label (the
   * op types by default), the transaction's label for 'commit' and 'cancel'
   * ('취소: ' first for cancel), and '실행 취소: ' / '다시 실행: ' plus the
   * history entry's label for undo and redo.
   */
  label: string;
}

export type OpListener = (event: OpEvent) => void;

export interface DispatchOptions {
  /** Shown in the history; defaults to the op types. Ignored inside a transaction. */
  label?: string;
}

export interface EditorState {
  /** The document shown: the one being edited, or a past version while `viewing`. */
  doc: CanvasDocument;
  /** +1 every time an op actually changes `doc`; 0 after loadDocument, enterVersion and exitVersion. */
  docVersion: number;
  /** Set while a past version is shown read-only: every op, undo and redo is refused. */
  viewing: VersionView | null;
  undoStack: readonly HistoryEntry[];
  redoStack: readonly HistoryEntry[];
  transaction: Transaction | null;
  breakpoint: Breakpoint;
  /** Never a component the doc lacks: ops and loads that remove it go back to the page. */
  surface: Surface;
  /**
   * The state whose style the inspector edits and the canvas previews on the
   * selected node; null: the base style. Not in the history. Back to null when
   * the surface changes or the breakpoint leaves desktop (and, through
   * bindInteractionStateToSelection, when the primary selection changes).
   */
  interactionState: InteractionState | null;
  /**
   * While a component's original is shown: the option chosen per axis (in
   * the order they were chosen) that the canvas previews and the inspector's
   * style section edits; null: every variant (the base style). Not in the
   * history. Back to null when the surface changes or the breakpoint leaves
   * desktop; an axis or option the component no longer has drops out of it.
   * Never set together with `interactionState` (the IR cannot combine them).
   */
  variantTarget: VariantTarget | null;
  /** The axis of `variantTarget` style edits go into; null exactly when it is null. */
  variantWriteAxis: string | null;

  dispatch: (opOrOps: Op | readonly Op[], options?: DispatchOptions) => StoreResult;
  beginTransaction: (label: string) => StoreResult;
  commitTransaction: () => StoreResult;
  cancelTransaction: () => StoreResult;
  undo: () => StoreResult;
  redo: () => StoreResult;
  /** Replaces the document, clears history and any transaction, resets docVersion to 0, ends `viewing`. */
  loadDocument: (doc: CanvasDocument) => void;
  /**
   * Shows `doc`, a past version, read-only and in its base style. The edited
   * document, its surface and the history stay as they are until exitVersion;
   * showing another version meanwhile keeps them too. False (and no change)
   * during a transaction.
   */
  enterVersion: (version: VersionView['version'], doc: CanvasDocument) => boolean;
  /**
   * Back to the edited document, its surface and (on desktop) the state or
   * variant chosen there; false when no version is shown.
   */
  exitVersion: () => boolean;
  setBreakpoint: (breakpoint: Breakpoint) => void;
  /**
   * False (and no change) for a state while the breakpoint is not desktop
   * (states are desktop-only) or a variant is targeted.
   */
  setInteractionState: (state: InteractionState | null) => boolean;
  /**
   * Chooses `option` on `axis` of the shown component (it becomes the axis
   * style edits go into), or with null leaves that axis to every variant.
   * Choosing clears `interactionState`. False (and no change) on a page, off
   * desktop, or for an axis or option the component lacks.
   */
  setVariantTarget: (axis: string, option: string | null) => boolean;
  /** Makes `axis`, already in `variantTarget`, the one style edits go into; false otherwise. */
  setVariantWriteAxis: (axis: string) => boolean;
  /** Shows `surface`; false (and no change) for a component the doc lacks or during a transaction. */
  setSurface: (surface: Surface) => boolean;
  /** O(1). Undefined for page and component roots and for unknown ids. */
  getParent: (id: NodeId) => NodeId | undefined;
  /** Called after every change made by ops; returns the unsubscribe function. */
  subscribeOps: (listener: OpListener) => () => void;
}

export type EditorStore = StoreApi<EditorState>;

export interface CreateEditorStoreOptions {
  /** Defaults to createEmptyDocument(). */
  doc?: CanvasDocument;
  /** Receives what an op listener throws. Defaults to console.error. */
  onListenerError?: (error: unknown) => void;
}

/** The document being edited (the server's, plus unsaved edits), also while a past version is shown. */
export const editedDoc = (state: Pick<EditorState, 'doc' | 'viewing'>): CanvasDocument =>
  state.viewing?.editing.doc ?? state.doc;

export const selectCanUndo = (state: EditorState): boolean =>
  state.transaction === null && state.undoStack.length > 0;

export const selectCanRedo = (state: EditorState): boolean =>
  state.transaction === null && state.redoStack.length > 0;

const ok: StoreResult = { ok: true };
const fail = (error: OpError | StoreErrorCode): StoreResult => ({ ok: false, error });

const pushBounded = (stack: readonly HistoryEntry[], entry: HistoryEntry): HistoryEntry[] => {
  const next = [...stack, entry];
  return next.length > UNDO_LIMIT ? next.slice(next.length - UNDO_LIMIT) : next;
};

export function createEditorStore(options: CreateEditorStoreOptions = {}): EditorStore {
  const reportListenerError =
    options.onListenerError ??
    ((error: unknown) => {
      console.error('An op listener threw:', error);
    });
  const initialDoc = options.doc ?? createEmptyDocument();
  let parentIndex = buildParentIndex(initialDoc);
  const listeners = new Set<OpListener>();

  return createStore<EditorState>()((set, get) => {
    const notify = (event: OpEvent): void => {
      for (const listener of [...listeners]) {
        try {
          listener(event);
        } catch (error) {
          reportListenerError(error);
        }
      }
    };

    /** `surface`, and the base style of every variant again when it is another surface. */
    const surfaceChange = (surface: Surface): Partial<EditorState> =>
      sameSurface(surface, get().surface)
        ? { surface }
        : { surface, interactionState: null, variantTarget: null, variantWriteAxis: null };

    /** `change` for `doc`, with the variant target it leaves valid (keptVariantTarget). */
    const withKeptTarget = (
      doc: CanvasDocument,
      change: Partial<EditorState>,
    ): Partial<EditorState> => {
      const after = { ...get(), ...change };
      return {
        ...change,
        ...keptVariantTarget(doc, after.surface, after.variantTarget, after.variantWriteAxis),
      };
    };

    /**
     * Applies `ops` to the current doc. On success the doc, docVersion and
     * parent index are updated together with `extra`, and listeners hear
     * about it; on an OpError nothing changes. `extra` gets changed = false
     * when the ops left the doc as it was (then no version bump, no event).
     * The one way ops reach the doc (dispatch, undo, redo, cancel), so the one
     * place that refuses them while a past version is shown.
     */
    const apply = (
      ops: readonly Op[],
      source: OpSource,
      label: string,
      extra: (inverses: Op[], changed: boolean) => Partial<EditorState>,
    ): StoreResult => {
      const { doc, docVersion, viewing } = get();
      if (viewing !== null) return fail('VIEWING_VERSION');
      let result;
      try {
        result = applyOps(doc, ops);
      } catch (error) {
        if (error instanceof OpError) return fail(error);
        throw error;
      }
      const changed = result.doc !== doc;
      if (!changed) {
        const same = extra(result.inverses, false);
        set(same.surface === undefined ? same : { ...same, ...surfaceChange(same.surface) });
        return ok;
      }
      updateParentIndexForOps(parentIndex, ops, result.inverses);
      const nextVersion = docVersion + 1;
      const next = { ...extra(result.inverses, true), doc: result.doc, docVersion: nextVersion };
      // The shown component may be gone (removeComponent, an undone extract), or the axis
      // or option the variant target names (an axis removed, an option renamed).
      set(
        withKeptTarget(result.doc, {
          ...next,
          ...surfaceChange(surfaceIn(result.doc, next.surface ?? get().surface)),
        }),
      );
      // Copies, so a listener that mutates its event cannot corrupt the history.
      notify({
        ops: [...ops],
        inverses: [...result.inverses],
        source,
        docVersion: nextVersion,
        label,
      });
      return ok;
    };

    /**
     * Shows `doc` in place of the current one, leaving the history alone; in
     * its base style unless `target` names a state or variant.
     */
    const showDocument = (
      doc: CanvasDocument,
      surface: Surface,
      viewing: VersionView | null,
      target: Partial<VersionView['editing']> = {},
    ): void => {
      parentIndex = buildParentIndex(doc);
      set({
        doc,
        docVersion: 0,
        viewing,
        surface: surfaceIn(doc, surface),
        interactionState: null,
        variantTarget: null,
        variantWriteAxis: null,
        ...target,
      });
    };

    return {
      doc: initialDoc,
      docVersion: 0,
      viewing: null,
      undoStack: [],
      redoStack: [],
      transaction: null,
      breakpoint: 'desktop',
      surface: PAGE_SURFACE,
      interactionState: null,
      variantTarget: null,
      variantWriteAxis: null,

      dispatch: (opOrOps, dispatchOptions = {}) => {
        const ops: Op[] = Array.isArray(opOrOps) ? [...opOrOps] : [opOrOps as Op];
        const label = dispatchOptions.label ?? ops.map((op) => op.t).join(', ');
        return apply(ops, 'dispatch', label, (inverses, changed) => {
          if (!changed) return {};
          const { transaction, undoStack } = get();
          if (transaction !== null) {
            // Newer inverses go first so the whole list undoes newest-first.
            return {
              transaction: {
                ...transaction,
                ops: [...transaction.ops, ...ops],
                inverses: [...inverses, ...transaction.inverses],
              },
            };
          }
          const entry = { label, ops, inverses, surface: get().surface };
          return { undoStack: pushBounded(undoStack, entry), redoStack: [] };
        });
      },

      beginTransaction: (label) => {
        // Its ops would all be refused, its cancel too.
        if (get().viewing !== null) return fail('VIEWING_VERSION');
        if (get().transaction !== null) return fail('TRANSACTION_ACTIVE');
        set({ transaction: { label, ops: [], inverses: [], surface: get().surface } });
        return ok;
      },

      commitTransaction: () => {
        const { transaction, undoStack } = get();
        if (transaction === null) return fail('NO_TRANSACTION');
        if (transaction.ops.length === 0) {
          set({ transaction: null });
          return ok;
        }
        set({ transaction: null, undoStack: pushBounded(undoStack, transaction), redoStack: [] });
        notify({
          ops: [...transaction.ops],
          inverses: [...transaction.inverses],
          source: 'commit',
          docVersion: get().docVersion,
          label: transaction.label,
        });
        return ok;
      },

      cancelTransaction: () => {
        const { transaction } = get();
        if (transaction === null) return fail('NO_TRANSACTION');
        return apply(transaction.inverses, 'cancel', `취소: ${transaction.label}`, () => ({
          transaction: null,
        }));
      },

      undo: () => {
        const { transaction, undoStack } = get();
        if (transaction !== null) return fail('TRANSACTION_ACTIVE');
        const entry = undoStack.at(-1);
        if (entry === undefined) return fail('NOTHING_TO_UNDO');
        return apply(entry.inverses, 'undo', `실행 취소: ${entry.label}`, () => ({
          undoStack: undoStack.slice(0, -1),
          redoStack: [...get().redoStack, entry],
          surface: entry.surface,
        }));
      },

      redo: () => {
        const { transaction, redoStack } = get();
        if (transaction !== null) return fail('TRANSACTION_ACTIVE');
        const entry = redoStack.at(-1);
        if (entry === undefined) return fail('NOTHING_TO_REDO');
        return apply(entry.ops, 'redo', `다시 실행: ${entry.label}`, () => ({
          undoStack: pushBounded(get().undoStack, entry),
          redoStack: redoStack.slice(0, -1),
          surface: entry.surface,
        }));
      },

      loadDocument: (doc) => {
        parentIndex = buildParentIndex(doc);
        set(
          withKeptTarget(doc, {
            doc,
            docVersion: 0,
            undoStack: [],
            redoStack: [],
            transaction: null,
            viewing: null,
            ...surfaceChange(surfaceIn(doc, get().surface)),
          }),
        );
      },

      enterVersion: (version, doc) => {
        const { transaction, viewing, doc: edited, surface } = get();
        if (transaction !== null) return false;
        const { interactionState, variantTarget, variantWriteAxis } = get();
        const editing = viewing?.editing ?? {
          doc: edited,
          surface,
          interactionState,
          variantTarget,
          variantWriteAxis,
        };
        showDocument(doc, surface, { version, editing });
        return true;
      },

      exitVersion: () => {
        const { viewing, breakpoint } = get();
        if (viewing === null) return false;
        const { doc, surface, ...target } = viewing.editing;
        // States and variants are desktop-only, and the breakpoint may have changed meanwhile.
        showDocument(doc, surface, null, breakpoint === 'desktop' ? target : {});
        return true;
      },

      setBreakpoint: (breakpoint) => {
        set(
          breakpoint === 'desktop'
            ? { breakpoint }
            : { breakpoint, interactionState: null, variantTarget: null, variantWriteAxis: null },
        );
      },

      setInteractionState: (interactionState) => {
        if (interactionState !== null) {
          if (get().breakpoint !== 'desktop' || get().variantTarget !== null) return false;
        }
        if (get().interactionState !== interactionState) set({ interactionState });
        return true;
      },

      setVariantTarget: (axis, option) => {
        const { doc, surface, breakpoint, variantTarget, variantWriteAxis } = get();
        if (surface.kind !== 'component') return false;
        const def = doc.components[surface.id]?.variants?.find((each) => each.name === axis);
        if (def === undefined) return false;
        const rest = Object.fromEntries(
          Object.entries(variantTarget ?? {}).filter(([name]) => name !== axis),
        );
        if (option === null) {
          set(withKeptTarget(doc, { variantTarget: rest, variantWriteAxis }));
          return true;
        }
        if (breakpoint !== 'desktop' || !def.options.includes(option)) return false;
        // Last in the record: the axis chosen most recently.
        set({
          variantTarget: { ...rest, [axis]: option },
          variantWriteAxis: axis,
          interactionState: null,
        });
        return true;
      },

      setVariantWriteAxis: (axis) => {
        const { variantTarget } = get();
        if (variantTarget === null || !Object.hasOwn(variantTarget, axis)) return false;
        set({ variantWriteAxis: axis });
        return true;
      },

      setSurface: (surface) => {
        if (get().transaction !== null) return false;
        if (surfaceIn(get().doc, surface) !== surface) return false;
        set(surfaceChange(surface));
        return true;
      },

      getParent: (id) => parentIndex.get(id),

      subscribeOps: (listener) => {
        const entry = (event: OpEvent) => listener(event);
        listeners.add(entry);
        return () => {
          listeners.delete(entry);
        };
      },
    };
  });
}
