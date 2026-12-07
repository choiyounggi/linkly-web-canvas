// 컴포넌트로 만들기 and 분리 wired to the stores. Each plan's ops go out in one
// dispatch, so one ⌘Z undoes the whole change.
import {
  createId,
  planDetachInstance,
  planExtractComponent,
  type IdGenerator,
  type NodeId,
  type Op,
  type PropField,
} from '@linkly/ir';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { SelectionStore } from '../selection/selectionStore';
import type { EditorStore } from '../store';

export interface ExtractRequest {
  /** The selection when the dialog opened. */
  ids: readonly NodeId[];
  /** Focus goes back here on 취소 / Escape. */
  returnFocus: HTMLElement | null;
}

export interface ExtractDialogState {
  request: ExtractRequest | null;
  open(ids: readonly NodeId[]): void;
  close(): void;
}

export type ExtractDialogStore = StoreApi<ExtractDialogState>;

export function createExtractDialogStore(): ExtractDialogStore {
  return createStore<ExtractDialogState>()((set) => ({
    request: null,
    open(ids) {
      const active = typeof document === 'undefined' ? null : document.activeElement;
      set({
        request: { ids: [...ids], returnFocus: active instanceof HTMLElement ? active : null },
      });
    },
    close() {
      set({ request: null });
    },
  }));
}

/** The editor's one 컴포넌트로 만들기 dialog. */
export const extractDialogStore: ExtractDialogStore = createExtractDialogStore();

export type ActionResult = { ok: true; id: NodeId } | { ok: false; error: unknown };

/** The id of the node the last op of a plan inserts (the instance, or the detached root). */
const insertedRoot = (ops: readonly Op[]): NodeId | undefined => {
  const last = ops.at(-1);
  return last?.t === 'insert' ? last.nodes[0]?.id : undefined;
};

/** A plan's ops as one dispatch; the plan's OpError or the store's refusal comes back as the error. */
function run(editor: EditorStore, plan: () => Op[]): ActionResult {
  let ops: Op[];
  try {
    ops = plan();
  } catch (error) {
    return { ok: false, error };
  }
  const state = editor.getState();
  // A drag holds a transaction open: these ops would land inside it and its cancel would drop them.
  if (state.transaction !== null) return { ok: false, error: new Error('TRANSACTION_ACTIVE') };
  const id = insertedRoot(ops);
  if (id === undefined) return { ok: false, error: new Error('the plan inserts nothing') };
  const result = state.dispatch(ops);
  return result.ok ? { ok: true, id } : { ok: false, error: result.error };
}

export interface ExtractInput {
  ids: readonly NodeId[];
  name: string;
  expose: readonly { node: NodeId; field: PropField; name: string }[];
}

/** Makes the component, selects its instance; `id` is the instance. */
export function extractComponent(
  editor: EditorStore,
  selection: SelectionStore,
  input: ExtractInput,
  newId: IdGenerator = createId,
): ActionResult {
  const result = run(editor, () =>
    planExtractComponent(editor.getState().doc, { ...input, newId }),
  );
  if (result.ok) selection.getState().select([result.id], 'replace');
  return result;
}

/** Replaces local instance `id` with a copy of its component's tree and selects that copy. */
export function detachInstance(
  editor: EditorStore,
  selection: SelectionStore,
  id: NodeId,
  newId: IdGenerator = createId,
): ActionResult {
  const result = run(editor, () => planDetachInstance(editor.getState().doc, { id, newId }));
  if (result.ok) selection.getState().select([result.id], 'replace');
  return result;
}
