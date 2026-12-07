// Canvas edits wired to the stores: what the keymap, the palette and the
// overlay call. Every command that makes ops checks canEdit() first; the
// keyboard and palette ones also wait for a drag's transaction to end.
import { createId, type CanvasNode, type NodeId } from '@linkly/ir';
import type { SelectionStore } from '../selection/selectionStore';
import type { EditorStore } from '../store';
import type { CanvasStore } from './canvasStore';
import { createNodeFromPalette, resolveCreatableEntry } from './createNode';
import {
  deleteOps,
  duplicateOps,
  editableSelection,
  escapeSelection,
  nudgeOps,
  textEditOp,
  textEditTarget,
  type ArrowKey,
} from './editOps';
import { isContainer } from './geometry';
import { firstRootId, type RuntimeBridge, type TextEditEnd } from './runtimeBridge';
import type { ViewStore } from './viewStore';

/** The drag or resize in progress registers its cancel here (Escape calls it). */
export interface GestureSlot {
  /** null: no gesture in progress. */
  register(cancel: (() => void) | null): void;
  /** Cancels the gesture in progress; false when there is none. */
  cancel(): boolean;
}

export function createGestureSlot(): GestureSlot {
  let current: (() => void) | null = null;
  return {
    register(cancel) {
      current = cancel;
    },
    cancel() {
      const cancel = current;
      if (cancel === null) return false;
      current = null;
      cancel();
      return true;
    },
  };
}

export interface CanvasCommandDeps {
  editor: EditorStore;
  selection: SelectionStore;
  canvas: CanvasStore;
  view: ViewStore;
  gesture: GestureSlot;
  /** The bridge of the canvas iframe shown now, if any. */
  getBridge: () => RuntimeBridge | null;
  /** useEditingAllowed() at the time of the call. */
  isEditingAllowed: () => boolean;
  newId?: () => NodeId;
}

export interface CanvasCommands {
  /** Ops may be made: editing is allowed and the runtime is ready. */
  canEdit(): boolean;
  undo(): void;
  redo(): void;
  deleteSelection(): void;
  nudge(key: ArrowKey, large: boolean): void;
  duplicate(): void;
  /** Edits `id` (default: the primary selection) in place; false when it cannot. */
  startTextEdit(id?: NodeId): boolean;
  /** What the runtime's textEditEnd does: keeps the text and leaves edit mode. */
  finishTextEdit(end: TextEditEnd): void;
  escape(): void;
  /**
   * Inserts what palette item `entryId` makes at `parent`/`index` (x/y for a
   * free parent) and selects it. Returns the new id, or null when nothing was made.
   */
  insertFromPalette(
    entryId: string,
    at?: { parent: NodeId; index: number; x?: number; y?: number },
  ): NodeId | null;
  zoomIn(): void;
  zoomOut(): void;
  zoomReset(): void;
  zoomFit(): void;
}

export function createCanvasCommands({
  editor,
  selection,
  canvas,
  view,
  gesture,
  getBridge,
  isEditingAllowed,
  newId = () => createId('n'),
}: CanvasCommandDeps): CanvasCommands {
  const canEdit = () => isEditingAllowed() && canvas.getState().status === 'ready';
  /**
   * canEdit() and no transaction open. A drag keeps one open while it moves:
   * a key or palette op then would land inside it. Not for the drag's own ops.
   */
  const canKeyEdit = () => canEdit() && editor.getState().transaction === null;
  const selected = () => selection.getState().selected;

  /** Where Enter on a palette item inserts: into the selected container, after a selected leaf, or at the root's end. */
  const defaultInsertPoint = (): { parent: NodeId; index: number } | null => {
    const { doc, getParent } = editor.getState();
    const root = firstRootId(doc);
    if (root === null) return null;
    const atRootEnd = { parent: root, index: doc.nodes[root]?.children.length ?? 0 };
    const primary = selected().at(-1);
    // Nothing selected, a page root, or a locked node: the root's end.
    if (primary === undefined || editableSelection(doc, [primary], getParent).length === 0) {
      return atRootEnd;
    }
    const node = doc.nodes[primary] as CanvasNode;
    if (isContainer(node)) return { parent: primary, index: node.children.length };
    const parent = getParent(primary) as NodeId;
    return { parent, index: (doc.nodes[parent]?.children.indexOf(primary) ?? -1) + 1 };
  };

  return {
    canEdit,
    undo() {
      if (isEditingAllowed()) editor.getState().undo();
    },
    redo() {
      if (isEditingAllowed()) editor.getState().redo();
    },
    deleteSelection() {
      if (!canKeyEdit()) return;
      const { doc, getParent, dispatch } = editor.getState();
      const ops = deleteOps(doc, selected(), getParent);
      if (ops.length > 0) dispatch(ops);
    },
    nudge(key, large) {
      if (!canKeyEdit()) return;
      const { doc, getParent, breakpoint, dispatch } = editor.getState();
      const ops = nudgeOps(doc, selected(), getParent, breakpoint, key, large ? 10 : 1);
      if (ops.length > 0) dispatch(ops);
    },
    duplicate() {
      if (!canKeyEdit()) return;
      const { doc, getParent, breakpoint, dispatch } = editor.getState();
      const { ops, copies } = duplicateOps(doc, selected(), getParent, breakpoint, newId);
      if (ops.length > 0 && dispatch(ops).ok) selection.getState().select(copies, 'replace');
    },
    startTextEdit(id) {
      if (!canKeyEdit()) return false;
      const target = id ?? selected().at(-1);
      const bridge = getBridge();
      if (target === undefined || bridge === null) return false;
      const { doc, getParent } = editor.getState();
      const node = doc.nodes[target];
      if (node === undefined || editableSelection(doc, [target], getParent).length === 0) {
        return false;
      }
      if (textEditTarget(node, canvas.getState().palette) === null) return false;
      if (!bridge.startTextEdit(target)) return false;
      if (!selected().includes(target)) selection.getState().select([target], 'replace');
      selection.getState().setEditingText(target);
      return true;
    },
    finishTextEdit({ id, text, committed }) {
      if (selection.getState().editingText === id) selection.getState().setEditingText(null);
      if (!committed || !canEdit()) return;
      const { doc, dispatch } = editor.getState();
      const op = textEditOp(doc, canvas.getState().palette, id, text);
      if (op !== null) dispatch(op);
    },
    escape() {
      const { editingText } = selection.getState();
      if (editingText !== null) {
        const bridge = getBridge();
        if (bridge === null) selection.getState().setEditingText(null);
        else bridge.cancelTextEdit();
        return;
      }
      if (gesture.cancel()) return;
      const next = escapeSelection(selected(), editor.getState().getParent);
      if (next.length === 0) selection.getState().clear();
      else selection.getState().select(next, 'replace');
    },
    insertFromPalette(entryId, at) {
      if (!canKeyEdit()) return null;
      const { doc, dispatch } = editor.getState();
      const entry = resolveCreatableEntry(entryId, canvas.getState().palette, doc.components);
      const point = at ?? defaultInsertPoint();
      if (entry === null || point === null) return null;
      if (doc.nodes[point.parent] === undefined) return null;
      const id = newId();
      let node = createNodeFromPalette(entry, id);
      if (at?.x !== undefined && at.y !== undefined) {
        // A new node: its position goes in the base style, so every breakpoint shows it there.
        node = { ...node, style: { ...node.style, x: at.x, y: at.y } };
      }
      if (!dispatch({ t: 'insert', parent: point.parent, index: point.index, nodes: [node] }).ok) {
        return null;
      }
      selection.getState().select([id], 'replace');
      return id;
    },
    zoomIn: () => view.getState().zoomIn(),
    zoomOut: () => view.getState().zoomOut(),
    zoomReset: () => view.getState().zoomReset(),
    zoomFit: () => view.getState().zoomFit(),
  };
}
