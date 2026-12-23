// Canvas edits wired to the stores: what the keymap, the palette and the
// overlay call. Every command that makes ops checks canEdit() first; the
// keyboard and palette ones also wait for a drag's transaction to end.
import { createId, OpError, type CanvasDocument, type CanvasNode, type NodeId } from '@linkly/ir';
import { isEffectivelyLocked } from '../model/nodeModel';
import type { SelectionStore } from '../selection/selectionStore';
import { PAGE_SURFACE, surfaceRootId, type EditorStore } from '../store';
import type { CanvasStore } from './canvasStore';
import { createNodeFromPalette, resolveCreatableEntry } from './createNode';
import {
  deleteOps,
  duplicateOps,
  editableSelection,
  escapeSelection,
  isSelfOrDescendant,
  nudgeOps,
  textEditOp,
  textEditTarget,
  type ArrowKey,
} from './editOps';
import { isContainer } from './geometry';
import type { RuntimeBridge, TextEditEnd } from './runtimeBridge';
import {
  surfaceSessionStore as defaultSurfaceSession,
  type SurfaceSessionStore,
} from './surfaceSession';
import type { ViewStore } from './viewStore';

/**
 * What the banner says when a delete in component `componentId`'s original
 * hit a node one of its props exposes (`removed` are the ids the delete took).
 */
export function propTargetMessage(
  doc: CanvasDocument,
  componentId: string,
  removed: readonly NodeId[],
  getParent: (id: NodeId) => NodeId | undefined,
): string {
  const prop = doc.components[componentId]?.props.find(({ target }) =>
    removed.some((id) => isSelfOrDescendant(target.node, id, getParent)),
  );
  const what = prop === undefined ? '' : `'${prop.name}' 값으로 `;
  return `${what}밖에 내보낸 요소라 지울 수 없습니다. 먼저 노출을 해제하세요`;
}

export const ROOT_DELETE_MESSAGE = '원본의 맨 위 요소는 지울 수 없습니다';
export const ROOT_NOT_CONTAINER_MESSAGE = '원본의 맨 위 요소가 컨테이너가 아니라 넣을 수 없습니다';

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
  /** Defaults to the editor's one session. */
  session?: SurfaceSessionStore;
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
  /**
   * Opens the original of local instance `id` (default: the only selected
   * node) on the canvas; false when it is not one, is locked, or cannot switch.
   */
  enterComponent(id?: NodeId): boolean;
  /** Double-click and Enter: enterComponent, else startTextEdit. */
  activate(id?: NodeId): boolean;
  /**
   * Back to where the original was entered from (the outer original or the
   * page), selecting the instance it was entered through when it is still there.
   */
  exitComponent(): void;
  /** A palette drop found no place: says why in the banner when the original's root holds nothing. */
  noteDropRefused(): void;
  /** Ends a text edit, a gesture, then climbs the selection; with nothing selected, leaves the original. */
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
  session = defaultSurfaceSession,
  newId = () => createId('n'),
}: CanvasCommandDeps): CanvasCommands {
  /** Also read from the store: isEditingAllowed() follows it only after the next render. */
  const allowed = () => isEditingAllowed() && editor.getState().viewing === null;
  const canEdit = () => allowed() && canvas.getState().status === 'ready';
  /**
   * canEdit() and no transaction open. A drag keeps one open while it moves:
   * a key or palette op then would land inside it. Not for the drag's own ops.
   */
  const canKeyEdit = () => canEdit() && editor.getState().transaction === null;
  const selected = () => selection.getState().selected;

  /** The root of the component original shown, which can be selected; null on the page. */
  const selectableRoot = (): NodeId | null => {
    const { doc, surface } = editor.getState();
    return surface.kind === 'component' ? surfaceRootId(doc, surface) : null;
  };

  /** The original's root is a leaf (one Text made into a component): nothing goes in it. */
  const rootHoldsNothing = (): boolean => {
    const root = selectableRoot();
    const node = root === null ? undefined : editor.getState().doc.nodes[root];
    return node !== undefined && !isContainer(node);
  };

  /**
   * Where Enter on a palette item inserts: into the selected container, after a
   * selected leaf, or at the root's end; null when the root cannot hold children.
   */
  const defaultInsertPoint = (): { parent: NodeId; index: number } | null => {
    const { doc, getParent, surface } = editor.getState();
    const root = surfaceRootId(doc, surface);
    const rootNode = root === null ? undefined : doc.nodes[root];
    if (root === null || rootNode === undefined) return null;
    const atRootEnd = isContainer(rootNode)
      ? { parent: root, index: rootNode.children.length }
      : null;
    const primary = selected().at(-1);
    // Nothing selected, a root, or a locked node: the root's end.
    if (primary === undefined || editableSelection(doc, [primary], getParent).length === 0) {
      return atRootEnd;
    }
    const node = doc.nodes[primary] as CanvasNode;
    if (isContainer(node)) return { parent: primary, index: node.children.length };
    const parent = getParent(primary) as NodeId;
    return { parent, index: (doc.nodes[parent]?.children.indexOf(primary) ?? -1) + 1 };
  };

  const enterComponent = (id?: NodeId): boolean => {
    const current = selected();
    const target = id ?? (current.length === 1 ? current[0] : undefined);
    if (target === undefined) return false;
    const { doc, getParent, setSurface, surface: from } = editor.getState();
    const node = doc.nodes[target];
    if (node?.kind !== 'instance' || node.component?.source !== 'local') return false;
    const component = node.component.id;
    if (isEffectivelyLocked(doc.nodes, getParent, target)) return false;
    const s = session.getState();
    if (!s.internally(() => setSurface({ kind: 'component', id: component }))) return false;
    s.setEntered([...session.getState().entered, { from, component, instance: target }]);
    return true;
  };

  const exitComponent = (): void => {
    const { surface, setSurface } = editor.getState();
    if (surface.kind !== 'component') return;
    const s = session.getState();
    const top = s.entered.at(-1);
    const entry = top?.component === surface.id ? top : undefined;
    const back = entry?.from ?? PAGE_SURFACE;
    const rest = entry === undefined ? [] : s.entered.slice(0, -1);
    if (!s.internally(() => setSurface(back))) {
      // The outer original is gone: the page, with nothing to come back through.
      if (back.kind === 'page' || !s.internally(() => setSurface(PAGE_SURFACE))) return;
      s.setEntered([]);
      return;
    }
    s.setEntered(rest);
    if (entry === undefined) return;
    const { doc, getParent } = editor.getState();
    const root = surfaceRootId(doc, back);
    if (root !== null && isSelfOrDescendant(entry.instance, root, getParent)) {
      selection.getState().select([entry.instance], 'replace');
    }
  };

  const commands: CanvasCommands = {
    canEdit,
    undo() {
      if (allowed()) editor.getState().undo();
    },
    redo() {
      if (allowed()) editor.getState().redo();
    },
    deleteSelection() {
      if (!canKeyEdit()) return;
      const { doc, getParent, dispatch, surface } = editor.getState();
      const root = selectableRoot();
      if (root !== null && selected().includes(root)) {
        session.getState().setMessage(ROOT_DELETE_MESSAGE);
        return;
      }
      const ops = deleteOps(doc, selected(), getParent);
      if (ops.length === 0) return;
      const result = dispatch(ops);
      // Only a component's original holds prop targets: a page never hits this.
      if (
        !result.ok &&
        result.error instanceof OpError &&
        result.error.code === 'PROP_TARGET_IN_USE' &&
        surface.kind === 'component'
      ) {
        const removed = ops.flatMap((op) => (op.t === 'remove' ? [op.id] : []));
        session.getState().setMessage(propTargetMessage(doc, surface.id, removed, getParent));
      }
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
      // An original's root has no parent (editableSelection drops it) but its text can change.
      const editable =
        target === selectableRoot()
          ? !isEffectivelyLocked(doc.nodes, getParent, target)
          : editableSelection(doc, [target], getParent).length > 0;
      if (node === undefined || !editable) return false;
      if (textEditTarget(node, canvas.getState().palette) === null) return false;
      if (!bridge.startTextEdit(target)) return false;
      if (!selected().includes(target)) selection.getState().select([target], 'replace');
      selection.getState().setEditingText(target);
      return true;
    },
    finishTextEdit({ id, text, committed }) {
      if (selection.getState().editingText === id) selection.getState().setEditingText(null);
      if (!committed || !canEdit()) return;
      const { doc, dispatch, surface, getParent } = editor.getState();
      // Started on another surface (the original was left mid-edit): the edit just ends.
      const root = surfaceRootId(doc, surface);
      if (root === null || !isSelfOrDescendant(id, root, getParent)) return;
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
      if (selected().length === 0) {
        exitComponent();
        return;
      }
      const next = escapeSelection(selected(), editor.getState().getParent, selectableRoot());
      if (next.length === 0) selection.getState().clear();
      else selection.getState().select(next, 'replace');
    },
    enterComponent,
    activate(id) {
      return enterComponent(id) || commands.startTextEdit(id);
    },
    exitComponent,
    noteDropRefused() {
      if (rootHoldsNothing()) session.getState().setMessage(ROOT_NOT_CONTAINER_MESSAGE);
    },
    insertFromPalette(entryId, at) {
      if (!canKeyEdit()) return null;
      const { doc, dispatch, breakpoint } = editor.getState();
      const entry = resolveCreatableEntry(entryId, canvas.getState().palette, doc.components);
      if (entry === null) return null;
      const point = at ?? defaultInsertPoint();
      const parent = point === null ? undefined : doc.nodes[point.parent];
      // A leaf takes no children; the IR does not check it, so it is checked here.
      if (point === null || parent === undefined || !isContainer(parent)) {
        commands.noteDropRefused();
        return null;
      }
      const id = newId();
      let node = createNodeFromPalette(entry, id);
      if (at?.x !== undefined && at.y !== undefined) {
        const position = { x: at.x, y: at.y };
        // A new node in a frame free on every breakpoint: its position goes in the base
        // style, so every breakpoint shows it there. In a frame free only from some
        // breakpoint down, it goes in the layer of the first breakpoint that is free.
        const layer =
          breakpoint === 'desktop' || parent.layout.mode === 'free'
            ? undefined
            : breakpoint === 'mobile' && parent.responsiveLayout?.tablet?.mode === 'free'
              ? 'tablet'
              : breakpoint;
        node =
          layer === undefined
            ? { ...node, style: { ...node.style, ...position } }
            : {
                ...node,
                responsive: {
                  ...node.responsive,
                  [layer]: { ...node.responsive?.[layer], ...position },
                },
              };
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
  return commands;
}
