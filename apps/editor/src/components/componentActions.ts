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
import { errorText, type ErrorText } from './componentModel';
import { openModal } from './modalStore';

export interface ExtractRequest {
  /** Different for every opening: the dialog keys its form on it. */
  id: number;
  /** The selection when the dialog opened. */
  ids: readonly NodeId[];
  /** Focus goes back here on 취소 / Escape. */
  returnFocus: HTMLElement | null;
}

export interface ExtractDialogState {
  request: ExtractRequest | null;
  /** Opens the dialog for `ids`; does nothing while it is already open. */
  open(ids: readonly NodeId[]): void;
  close(): void;
}

export type ExtractDialogStore = StoreApi<ExtractDialogState>;

export function createExtractDialogStore(): ExtractDialogStore {
  let openings = 0;
  /** Closes this request's count in modalStore: an open request is modal before the dialog renders. */
  let release: (() => void) | null = null;
  return createStore<ExtractDialogState>()((set, get) => ({
    request: null,
    open(ids) {
      // A second ⌘⌥K or button press must not swap the ids under a form built for the first.
      if (get().request !== null) return;
      const active = typeof document === 'undefined' ? null : document.activeElement;
      openings += 1;
      release = openModal();
      set({
        request: {
          id: openings,
          ids: [...ids],
          returnFocus: active instanceof HTMLElement ? active : null,
        },
      });
    },
    close() {
      release?.();
      release = null;
      set({ request: null });
    },
  }));
}

/** The editor's one 컴포넌트로 만들기 dialog. */
export const extractDialogStore: ExtractDialogStore = createExtractDialogStore();

export interface DetachErrorState {
  /** Instance id → why 분리 failed for it. */
  errors: Readonly<Record<NodeId, ErrorText>>;
  report(id: NodeId, text: ErrorText): void;
  clear(): void;
}

export type DetachErrorStore = StoreApi<DetachErrorState>;

export function createDetachErrorStore(): DetachErrorStore {
  return createStore<DetachErrorState>()((set, get) => ({
    errors: {},
    report(id, text) {
      set({ errors: { ...get().errors, [id]: text } });
    },
    clear() {
      if (Object.keys(get().errors).length > 0) set({ errors: {} });
    },
  }));
}

/**
 * Why the last 분리 of an instance failed, shared by the 분리 button and ⌘⌥B
 * so both show it in that instance's section. Cleared when the selection
 * changes (EditorShell).
 */
export const detachErrorStore: DetachErrorStore = createDetachErrorStore();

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

/**
 * Replaces local instance `id` with a copy of its component's tree and
 * selects that copy. A failure goes to `errors` under `id` as the Korean
 * sentence the instance's section shows.
 */
export function detachInstance(
  editor: EditorStore,
  selection: SelectionStore,
  id: NodeId,
  newId: IdGenerator = createId,
  errors: DetachErrorStore = detachErrorStore,
): ActionResult {
  const result = run(editor, () => planDetachInstance(editor.getState().doc, { id, newId }));
  if (!result.ok) errors.getState().report(id, errorText(result.error, '분리하지 못했습니다'));
  if (result.ok) selection.getState().select([result.id], 'replace');
  return result;
}
