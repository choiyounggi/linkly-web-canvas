import type { PaletteEntry } from '@linkly/canvas-runtime/protocol';
import { describe, expect, it, vi } from 'vitest';
import { bindSelectionToDocument, createSelectionStore } from '../selection/selectionStore';
import { createEditorStore } from '../store';
import { createCanvasCommands, createGestureSlot, propTargetMessage } from './canvasCommands';
import { createCanvasStore } from './canvasStore';
import { componentDocument, localInstance } from './componentTestDocument';
import type { RuntimeBridge } from './runtimeBridge';
import { bindSurfaceSession, createSurfaceSessionStore } from './surfaceSession';
import { createViewStore } from './viewStore';

const BUTTON: PaletteEntry = {
  pack: '@linkly/ui-kit',
  name: 'Button',
  category: '기본',
  defaultSize: { width: 'hug', height: 'hug' },
  canHaveChildren: false,
  props: { label: { type: 'text', default: '버튼' } },
};

const ROW = { kind: 'component', id: 'cmp_row' } as const;
const PROP_MESSAGE = "'title' 값으로 밖에 내보낸 요소라 지울 수 없습니다. 먼저 노출을 해제하세요";

function setup({ lockedInstance = false } = {}) {
  const doc = componentDocument();
  if (lockedInstance) doc.nodes['inst1'] = localInstance('inst1', { meta: { locked: true } });
  const editor = createEditorStore({ doc });
  const selection = createSelectionStore();
  const canvas = createCanvasStore();
  canvas.setState({ status: 'ready', palette: [BUTTON] });
  const session = createSurfaceSessionStore();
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
    view: createViewStore(),
    gesture: createGestureSlot(),
    getBridge: () => bridge,
    isEditingAllowed: () => true,
    session,
    newId: () => `n_${++n}`,
  });
  bindSelectionToDocument(selection, editor);
  bindSurfaceSession(session, editor);
  return { editor, selection, session, commands, bridge };
}

describe('entering a component original', () => {
  it('double-click (activate) on a local instance opens its original, not a text edit', () => {
    const { editor, session, commands, bridge } = setup();
    expect(commands.activate('inst1')).toBe(true);
    expect(editor.getState().surface).toEqual(ROW);
    expect(session.getState().enteredFrom).toEqual({ component: 'cmp_row', instance: 'inst1' });
    expect(bridge.startTextEdit).not.toHaveBeenCalled();
  });

  it('Enter (activate with no id) opens the one selected local instance', () => {
    const { editor, selection, commands } = setup();
    selection.getState().select(['inst2']);
    expect(commands.activate()).toBe(true);
    expect(editor.getState().surface).toEqual(ROW);
    expect(selection.getState().selected).toEqual([]);
  });

  it('keeps a text edit for a pack instance and a text node', () => {
    const { editor, selection, commands, bridge } = setup();
    expect(commands.activate('btn')).toBe(true);
    expect(bridge.startTextEdit).toHaveBeenLastCalledWith('btn');
    expect(selection.getState().editingText).toBe('btn');
    selection.getState().select(['label']);
    expect(commands.activate()).toBe(true);
    expect(bridge.startTextEdit).toHaveBeenLastCalledWith('label');
    expect(editor.getState().surface).toEqual({ kind: 'page' });
  });

  it('does not open a locked instance, two selected instances, or nothing', () => {
    const { editor, selection, commands, bridge } = setup({ lockedInstance: true });
    expect(commands.enterComponent('inst1')).toBe(false);
    expect(commands.activate('inst1')).toBe(false);
    selection.getState().select(['inst1', 'inst2']);
    expect(commands.enterComponent()).toBe(false);
    selection.getState().clear();
    expect(commands.enterComponent()).toBe(false);
    expect(commands.enterComponent('ghost')).toBe(false);
    expect(editor.getState().surface).toEqual({ kind: 'page' });
    expect(bridge.startTextEdit).not.toHaveBeenCalled();
  });

  it('does not switch while a transaction is open', () => {
    const { editor, session, commands } = setup();
    editor.getState().beginTransaction('drag');
    expect(commands.enterComponent('inst1')).toBe(false);
    expect(session.getState().enteredFrom).toBeNull();
    expect(editor.getState().surface).toEqual({ kind: 'page' });
  });
});

describe('leaving a component original', () => {
  it('Escape climbs to the parent, clears at the original root, then goes back to the page', () => {
    const { editor, selection, commands } = setup();
    commands.activate('inst1');
    selection.getState().select(['inner']);
    commands.escape();
    expect(selection.getState().selected).toEqual(['box']);
    commands.escape();
    expect(selection.getState().selected).toEqual([]);
    expect(editor.getState().surface).toEqual(ROW);
    commands.escape();
    expect(editor.getState().surface).toEqual({ kind: 'page' });
    expect(selection.getState().selected).toEqual(['inst1']);
  });

  it('the banner button goes back and selects the instance entered from', () => {
    const { editor, selection, session, commands } = setup();
    commands.activate('inst2');
    selection.getState().select(['name']);
    commands.exitComponent();
    expect(editor.getState().surface).toEqual({ kind: 'page' });
    expect(selection.getState().selected).toEqual(['inst2']);
    expect(session.getState().enteredFrom).toBeNull();
  });

  it('selects nothing when the instance entered from is gone, or was never recorded', () => {
    const { editor, selection, commands } = setup();
    commands.activate('inst1');
    // An instance removed while the original was shown (e.g. by another tab's reload).
    editor.getState().dispatch({ t: 'remove', id: 'inst1' });
    commands.exitComponent();
    expect(editor.getState().surface).toEqual({ kind: 'page' });
    expect(selection.getState().selected).toEqual([]);

    expect(editor.getState().setSurface(ROW)).toBe(true);
    commands.exitComponent();
    expect(editor.getState().surface).toEqual({ kind: 'page' });
    expect(selection.getState().selected).toEqual([]);
  });

  it('Escape with nothing selected on the page changes nothing', () => {
    const { editor, selection, commands } = setup();
    commands.escape();
    expect(editor.getState().surface).toEqual({ kind: 'page' });
    expect(selection.getState().selected).toEqual([]);
  });
});

describe('deleting in a component original', () => {
  it('shows which prop blocks the delete and leaves the document as it was', () => {
    const { editor, selection, session, commands } = setup();
    commands.activate('inst1');
    const before = editor.getState().doc;
    selection.getState().select(['name']);
    commands.deleteSelection();
    expect(editor.getState().doc).toBe(before);
    expect(session.getState().message).toBe(PROP_MESSAGE);
  });

  it('names the prop when an ancestor of its target is deleted', () => {
    const { editor } = setup();
    const { doc, getParent } = editor.getState();
    expect(propTargetMessage(doc, 'cmp_row', ['box', 'name'], getParent)).toBe(PROP_MESSAGE);
    expect(propTargetMessage(doc, 'cmp_row', ['box'], getParent)).toBe(
      '밖에 내보낸 요소라 지울 수 없습니다. 먼저 노출을 해제하세요',
    );
    expect(propTargetMessage(doc, 'missing', [], getParent)).toContain('지울 수 없습니다');
  });

  it('clears the message at the next successful edit', () => {
    const { selection, session, commands } = setup();
    commands.activate('inst1');
    selection.getState().select(['name']);
    commands.deleteSelection();
    expect(session.getState().message).toBe(PROP_MESSAGE);
    // A failing edit keeps it.
    selection.getState().select(['row']);
    commands.deleteSelection();
    expect(session.getState().message).toBe(PROP_MESSAGE);
    selection.getState().select(['inner']);
    commands.deleteSelection();
    expect(session.getState().message).toBeNull();
  });

  it('clears the message when the surface changes', () => {
    const { selection, session, commands } = setup();
    commands.activate('inst1');
    selection.getState().select(['name']);
    commands.deleteSelection();
    commands.exitComponent();
    expect(session.getState().message).toBeNull();
  });

  it('inserts a palette item at the end of the original root with nothing selected', () => {
    const { editor, selection, commands } = setup();
    commands.activate('inst1');
    expect(commands.insertFromPalette('@linkly/ui-kit/Button')).toBe('n_1');
    expect(editor.getState().doc.nodes['row']?.children).toEqual(['name', 'box', 'n_1']);
    expect(selection.getState().selected).toEqual(['n_1']);
  });
});

describe('the selection on a surface change', () => {
  it('drops ids outside the new root when entering, leaving and undoing across surfaces', () => {
    const { editor, selection, commands } = setup();
    selection.getState().select(['label', 'inst1']);
    commands.enterComponent('inst1');
    expect(selection.getState().selected).toEqual([]);
    selection.getState().select(['name', 'inner']);
    selection.getState().setHovered('box');
    editor.getState().dispatch({ t: 'setText', id: 'name', text: 'Carol' });
    expect(editor.getState().setSurface({ kind: 'page' })).toBe(true);
    expect(selection.getState()).toMatchObject({ selected: [], hovered: null });

    selection.getState().select(['label']);
    // Undo goes back to the original where the edit was made: the page's label leaves.
    editor.getState().undo();
    expect(editor.getState().surface).toEqual(ROW);
    expect(selection.getState().selected).toEqual([]);
  });

  it('keeps ids under the new root, and the edited text node', () => {
    const { editor, selection } = setup();
    selection.getState().select(['label', 'inner']);
    selection.getState().setEditingText('inner');
    expect(editor.getState().setSurface(ROW)).toBe(true);
    expect(selection.getState()).toMatchObject({ selected: ['inner'], editingText: 'inner' });
    // Same surface again: no change, nothing dropped.
    editor.getState().setSurface(ROW);
    expect(selection.getState()).toMatchObject({ selected: ['inner'], editingText: 'inner' });
  });
});
