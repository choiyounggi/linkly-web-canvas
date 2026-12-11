import type { PaletteEntry } from '@linkly/canvas-runtime/protocol';
import { describe, expect, it, vi } from 'vitest';
import { createSelectionStore } from '../selection/selectionStore';
import { createEditorStore } from '../store';
import { frame, smallDocument } from '../store/testDocument';
import { createCanvasCommands, createGestureSlot } from './canvasCommands';
import { createCanvasStore } from './canvasStore';
import type { RuntimeBridge } from './runtimeBridge';
import { createViewStore } from './viewStore';

const BUTTON: PaletteEntry = {
  pack: '@linkly/ui-kit',
  name: 'Button',
  category: '기본',
  defaultSize: { width: 'hug', height: 'hug' },
  canHaveChildren: false,
  props: { label: { type: 'text', default: '버튼' } },
};

function setup({ allowed = true, ready = true, locked = false, free = false } = {}) {
  const doc = smallDocument();
  if (locked) doc.nodes['b'] = frame('b', { meta: { locked: true } });
  if (free) {
    doc.nodes['b'] = frame('b', { layout: { mode: 'free' }, children: ['c'] });
    doc.nodes['c'] = frame('c', { style: { x: 5, y: 7 } });
  }
  const editor = createEditorStore({ doc });
  const selection = createSelectionStore();
  const canvas = createCanvasStore();
  canvas.setState({ status: ready ? 'ready' : 'connecting', palette: [BUTTON] });
  const view = createViewStore();
  const gesture = createGestureSlot();
  const bridge = {
    hitTest: vi.fn(),
    startTextEdit: vi.fn(() => true),
    cancelTextEdit: vi.fn(),
    dispose: vi.fn(),
  } satisfies RuntimeBridge;
  let n = 0;
  const commands = createCanvasCommands({
    editor,
    selection,
    canvas,
    view,
    gesture,
    getBridge: () => bridge,
    isEditingAllowed: () => allowed,
    newId: () => `n_${++n}`,
  });
  const dispatch = vi.spyOn(editor.getState(), 'dispatch');
  return { editor, selection, canvas, view, commands, bridge, gesture, dispatch };
}

describe('canvas commands', () => {
  it('deletes the selection as one undo step', () => {
    const { editor, selection, commands } = setup();
    selection.getState().select(['b', 'label']);
    commands.deleteSelection();
    expect(editor.getState().doc.nodes['root']?.children).toEqual(['a']);
    expect(editor.getState().undoStack).toHaveLength(1);
  });

  it('makes no op when deleting, nudging or duplicating a locked node', () => {
    const { selection, commands, dispatch } = setup({ locked: true });
    selection.getState().select(['b']);
    commands.deleteSelection();
    commands.nudge('ArrowDown', false);
    commands.duplicate();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('nudges by 10 with Shift and by 1 without', () => {
    const { editor, selection, commands } = setup({ free: true });
    selection.getState().select(['c']);
    commands.nudge('ArrowRight', true);
    expect(editor.getState().doc.nodes['c']?.style).toMatchObject({ x: 15, y: 7 });
    commands.nudge('ArrowRight', false);
    commands.nudge('ArrowUp', true);
    expect(editor.getState().doc.nodes['c']?.style).toMatchObject({ x: 16, y: -3 });
  });

  it('makes no op from the key and palette commands while a transaction is open', () => {
    const { editor, selection, commands, dispatch, bridge } = setup({ free: true });
    selection.getState().select(['c']);
    expect(editor.getState().beginTransaction('이동').ok).toBe(true);
    commands.deleteSelection();
    commands.duplicate();
    commands.nudge('ArrowRight', false);
    expect(commands.startTextEdit('label')).toBe(false);
    expect(commands.insertFromPalette('stack')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    expect(bridge.startTextEdit).not.toHaveBeenCalled();

    editor.getState().cancelTransaction();
    commands.deleteSelection();
    expect(editor.getState().doc.nodes['c']).toBeUndefined();
  });

  it('makes no op from Delete when editing is not allowed or the runtime is not ready', () => {
    for (const options of [{ allowed: false }, { ready: false }]) {
      const { selection, commands, dispatch, editor } = setup(options);
      selection.getState().select(['label']);
      commands.deleteSelection();
      expect(dispatch).not.toHaveBeenCalled();
      expect(editor.getState().doc.nodes['label']).toBeDefined();
    }
  });

  it('blocks undo only when editing is not allowed', () => {
    const notReady = setup({ ready: false });
    notReady.editor.getState().dispatch({ t: 'remove', id: 'label' });
    notReady.commands.undo();
    expect(notReady.editor.getState().doc.nodes['label']).toBeDefined();

    const blocked = setup({ allowed: false });
    blocked.editor.getState().dispatch({ t: 'remove', id: 'label' });
    blocked.commands.undo();
    expect(blocked.editor.getState().doc.nodes['label']).toBeUndefined();
  });

  it('duplicates and selects the copies', () => {
    const { editor, selection, commands } = setup();
    selection.getState().select(['label']);
    commands.duplicate();
    expect(editor.getState().doc.nodes['root']?.children).toEqual(['a', 'b', 'label', 'n_1']);
    expect(selection.getState().selected).toEqual(['n_1']);
  });

  it('inserts a palette item into the selected container, after a selected leaf, or at the root end', () => {
    const { editor, selection, commands } = setup();
    expect(commands.insertFromPalette('stack')).toBe('n_1');
    expect(editor.getState().doc.nodes['root']?.children.at(-1)).toBe('n_1');
    expect(selection.getState().selected).toEqual(['n_1']);

    selection.getState().select(['a']);
    commands.insertFromPalette('@linkly/ui-kit/Button');
    expect(editor.getState().doc.nodes['a']?.children).toEqual(['a1', 'n_2']);

    selection.getState().select(['a1']);
    commands.insertFromPalette('frame');
    expect(editor.getState().doc.nodes['a']?.children).toEqual(['a1', 'n_3', 'n_2']);
    expect(editor.getState().undoStack).toHaveLength(3);
  });

  it('puts a dropped position in the base style when the frame is free on desktop', () => {
    const { editor, commands } = setup({ free: true });
    editor.setState({ breakpoint: 'mobile' });
    commands.insertFromPalette('frame', { parent: 'b', index: 1, x: 30, y: 40 });
    const node = editor.getState().doc.nodes['n_1']!;
    expect(node.style).toMatchObject({ x: 30, y: 40 });
    expect(node.responsive).toBeUndefined();
  });

  it('puts it in the first breakpoint layer where a frame that is a stack on desktop is free', () => {
    const { editor, commands } = setup();
    editor.getState().dispatch({ t: 'setLayout', id: 'b', bp: 'mobile', layout: { mode: 'free' } });
    editor.setState({ breakpoint: 'mobile' });
    commands.insertFromPalette('frame', { parent: 'b', index: 0, x: 30, y: 40 });
    const node = editor.getState().doc.nodes['n_1']!;
    expect(node.style.x).toBeUndefined();
    expect(node.responsive).toEqual({ mobile: { x: 30, y: 40 } });

    editor.getState().dispatch([
      { t: 'setLayout', id: 'b', bp: 'mobile', layout: null },
      { t: 'setLayout', id: 'b', bp: 'tablet', layout: { mode: 'free' } },
    ]);
    commands.insertFromPalette('frame', { parent: 'b', index: 0, x: 1, y: 2 });
    // Free from tablet down: the tablet layer, so tablet shows it there too.
    expect(editor.getState().doc.nodes['n_2']?.responsive).toEqual({ tablet: { x: 1, y: 2 } });
  });

  it("inserts an instance of one of the document's local components", () => {
    const { editor, selection, commands } = setup();
    // `b` becomes the tree of component Card; the page keeps a and label.
    editor.getState().loadDocument({
      ...editor.getState().doc,
      nodes: {
        ...editor.getState().doc.nodes,
        root: { ...editor.getState().doc.nodes['root']!, children: ['a', 'label'] },
      },
      components: { card: { id: 'card', name: 'Card', root: 'b', props: [] } },
    });
    expect(commands.insertFromPalette('local:card')).toBe('n_1');
    expect(editor.getState().doc.nodes['n_1']).toMatchObject({
      kind: 'instance',
      component: { source: 'local', id: 'card' },
    });
    expect(selection.getState().selected).toEqual(['n_1']);
    expect(commands.insertFromPalette('local:ghost')).toBeNull();
  });

  it('inserts nothing for an item the runtime does not offer, or when editing is blocked', () => {
    const { commands, dispatch } = setup();
    expect(commands.insertFromPalette('button')).toBeNull();
    expect(commands.insertFromPalette('')).toBeNull();
    const blocked = setup({ allowed: false });
    expect(blocked.commands.insertFromPalette('stack')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    expect(blocked.dispatch).not.toHaveBeenCalled();
  });

  it('puts a free-parent drop at x/y in the base style', () => {
    const { editor, commands } = setup();
    commands.insertFromPalette('frame', { parent: 'b', index: 0, x: 12, y: 34 });
    expect(editor.getState().doc.nodes['n_1']?.style).toMatchObject({ x: 12, y: 34 });
  });

  it('starts a text edit on a text node, keeps the committed text and leaves edit mode', () => {
    const { editor, selection, commands, bridge } = setup();
    expect(commands.startTextEdit('label')).toBe(true);
    expect(bridge.startTextEdit).toHaveBeenCalledWith('label');
    expect(selection.getState()).toMatchObject({ selected: ['label'], editingText: 'label' });

    commands.finishTextEdit({ id: 'label', text: 'Bye', committed: true });
    expect(editor.getState().doc.nodes['label']?.text).toBe('Bye');
    expect(selection.getState().editingText).toBeNull();
  });

  it('makes no op for a cancelled or unchanged edit, and does not start on a frame', () => {
    const { selection, commands, dispatch, bridge } = setup();
    expect(commands.startTextEdit('a')).toBe(false);
    expect(commands.startTextEdit()).toBe(false);
    expect(bridge.startTextEdit).not.toHaveBeenCalled();
    selection.getState().setEditingText('label');
    commands.finishTextEdit({ id: 'label', text: 'changed', committed: false });
    commands.finishTextEdit({ id: 'label', text: 'Hello', committed: true });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('Escape cancels a text edit, then a gesture, then selects the parent, then clears', () => {
    const { selection, commands, bridge, gesture } = setup();
    selection.getState().select(['a1']);
    selection.getState().setEditingText('a1');
    commands.escape();
    expect(bridge.cancelTextEdit).toHaveBeenCalledTimes(1);

    selection.getState().setEditingText(null);
    const cancel = vi.fn();
    gesture.register(cancel);
    commands.escape();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(selection.getState().selected).toEqual(['a1']);

    commands.escape();
    expect(selection.getState().selected).toEqual(['a']);
    commands.escape();
    expect(selection.getState().selected).toEqual([]);
  });

  it('zooms through the view store', () => {
    const { commands, view } = setup();
    commands.zoomReset();
    commands.zoomIn();
    commands.zoomIn();
    expect(view.getState().zoom).toBe(2);
    commands.zoomFit();
    expect(view.getState().zoom).toBeNull();
    commands.zoomOut();
    expect(view.getState().zoom).toBe(0.75);
  });
});
