import type { PaletteEntry } from '@linkly/canvas-runtime/protocol';
import type { CanvasDocument } from '@linkly/ir';
import { describe, expect, it, vi } from 'vitest';
import { bindSelectionToDocument, createSelectionStore } from '../selection/selectionStore';
import { createEditorStore } from '../store';
import {
  createCanvasCommands,
  createGestureSlot,
  propTargetMessage,
  ROOT_DELETE_MESSAGE,
  ROOT_NOT_CONTAINER_MESSAGE,
} from './canvasCommands';
import { createCanvasStore } from './canvasStore';
import { componentDocument, localInstance, nestedDocument } from './componentTestDocument';
import type { RuntimeBridge } from './runtimeBridge';
import { bindSurfaceSession, createSurfaceSessionStore, entriesFor } from './surfaceSession';
import { createViewStore } from './viewStore';

const BUTTON: PaletteEntry = {
  pack: '@linkly/ui-kit',
  name: 'Button',
  category: '기본',
  defaultSize: { width: 'hug', height: 'hug' },
  canHaveChildren: false,
  props: { label: { type: 'text', default: '버튼' } },
};

const PAGE = { kind: 'page' } as const;
const ROW = { kind: 'component', id: 'cmp_row' } as const;
const BADGE = { kind: 'component', id: 'cmp_badge' } as const;
const LEAF = { kind: 'component', id: 'cmp_leaf' } as const;
const PROP_MESSAGE = "'title' 값으로 밖에 내보낸 요소라 지울 수 없습니다. 먼저 노출을 해제하세요";

function setup({
  lockedInstance = false,
  doc = componentDocument(),
}: { lockedInstance?: boolean; doc?: CanvasDocument } = {}) {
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
  const entered = () => session.getState().entered.map((e) => [e.from, e.component, e.instance]);
  return { editor, selection, session, commands, bridge, entered };
}

describe('entering a component original', () => {
  it('double-click (activate) on a local instance opens its original, not a text edit', () => {
    const { editor, commands, bridge, entered } = setup();
    expect(commands.activate('inst1')).toBe(true);
    expect(editor.getState().surface).toEqual(ROW);
    expect(entered()).toEqual([[PAGE, 'cmp_row', 'inst1']]);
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
    expect(editor.getState().surface).toEqual(PAGE);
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
    expect(editor.getState().surface).toEqual(PAGE);
    expect(bridge.startTextEdit).not.toHaveBeenCalled();
  });

  it('does not switch while a transaction is open', () => {
    const { editor, commands, entered } = setup();
    editor.getState().beginTransaction('drag');
    expect(commands.enterComponent('inst1')).toBe(false);
    expect(entered()).toEqual([]);
    expect(editor.getState().surface).toEqual(PAGE);
  });
});

describe('leaving a component original', () => {
  it('Escape climbs child → parent → the original root → nothing, then goes back to the page', () => {
    const { editor, selection, commands } = setup();
    commands.activate('inst1');
    selection.getState().select(['inner']);
    commands.escape();
    expect(selection.getState().selected).toEqual(['box']);
    commands.escape();
    expect(selection.getState().selected).toEqual(['row']);
    commands.escape();
    expect(selection.getState().selected).toEqual([]);
    expect(editor.getState().surface).toEqual(ROW);
    commands.escape();
    expect(editor.getState().surface).toEqual(PAGE);
    expect(selection.getState().selected).toEqual(['inst1']);
  });

  it('the banner button goes back and selects the instance entered from', () => {
    const { editor, selection, commands, entered } = setup();
    commands.activate('inst2');
    selection.getState().select(['name']);
    commands.exitComponent();
    expect(editor.getState().surface).toEqual(PAGE);
    expect(selection.getState().selected).toEqual(['inst2']);
    expect(entered()).toEqual([]);
  });

  it('selects nothing when the instance entered from is gone, or was never recorded', () => {
    const { editor, selection, commands } = setup();
    commands.activate('inst1');
    // An instance removed while the original was shown (e.g. by another tab's reload).
    editor.getState().dispatch({ t: 'remove', id: 'inst1' });
    commands.exitComponent();
    expect(editor.getState().surface).toEqual(PAGE);
    expect(selection.getState().selected).toEqual([]);

    expect(editor.getState().setSurface(ROW)).toBe(true);
    commands.exitComponent();
    expect(editor.getState().surface).toEqual(PAGE);
    expect(selection.getState().selected).toEqual([]);
  });

  it('ignores a top entry for another component: back to the page, the stack emptied', () => {
    const { editor, selection, session, commands, entered } = setup({ doc: nestedDocument() });
    expect(editor.getState().setSurface(ROW)).toBe(true);
    // An entry into Leaf from Badge's original does not lead back from UserRow.
    session.getState().setEntered([{ from: BADGE, component: 'cmp_leaf', instance: 'inst1' }]);
    commands.exitComponent();
    expect(editor.getState().surface).toEqual(PAGE);
    expect(entered()).toEqual([]);
    expect(selection.getState().selected).toEqual([]);
  });

  it('Escape with nothing selected on the page changes nothing', () => {
    const { editor, selection, commands } = setup();
    commands.escape();
    expect(editor.getState().surface).toEqual(PAGE);
    expect(selection.getState().selected).toEqual([]);
  });
});

describe('entering an original inside an original', () => {
  it('page → A → B, then each exit goes one step back and selects the instance', () => {
    const { editor, selection, commands, entered } = setup({ doc: nestedDocument() });
    expect(commands.activate('inst1')).toBe(true);
    expect(commands.activate('nb')).toBe(true);
    expect(editor.getState().surface).toEqual(BADGE);
    expect(entered()).toEqual([
      [PAGE, 'cmp_row', 'inst1'],
      [ROW, 'cmp_badge', 'nb'],
    ]);
    commands.exitComponent();
    expect(editor.getState().surface).toEqual(ROW);
    expect(selection.getState().selected).toEqual(['nb']);
    commands.exitComponent();
    expect(editor.getState().surface).toEqual(PAGE);
    expect(selection.getState().selected).toEqual(['inst1']);
    expect(entered()).toEqual([]);
  });

  it('goes to the page with an empty stack when the outer original is gone', () => {
    const { editor, selection, commands, entered } = setup({ doc: nestedDocument() });
    commands.activate('inst1');
    commands.activate('nb');
    // A reload without the outer component: its entry leads nowhere.
    editor.getState().loadDocument({
      ...editor.getState().doc,
      components: { cmp_badge: editor.getState().doc.components['cmp_badge']! },
    });
    commands.exitComponent();
    expect(editor.getState().surface).toEqual(PAGE);
    expect(selection.getState().selected).toEqual([]);
    expect(entered()).toEqual([]);
  });
});

describe('the stack after a surface change from elsewhere', () => {
  it('is emptied by ⌘Z back to the page', () => {
    const { editor, selection, commands, entered } = setup();
    editor.getState().dispatch({ t: 'setText', id: 'label', text: 'y' });
    commands.activate('inst1');
    expect(entered()).toHaveLength(1);
    // The last edit was made on the page: undo shows the page again.
    editor.getState().undo();
    expect(editor.getState().surface).toEqual(PAGE);
    expect(entered()).toEqual([]);
    // Back in the original from outside (redo has nothing; another panel's 편집):
    expect(editor.getState().setSurface(ROW)).toBe(true);
    commands.exitComponent();
    expect(selection.getState().selected).toEqual([]);
  });

  it('forgets the instance when another panel opens the same component (setSurface)', () => {
    const { editor, selection, commands, entered } = setup();
    commands.activate('inst1');
    expect(editor.getState().setSurface(PAGE)).toBe(true);
    expect(entered()).toEqual([]);
    expect(editor.getState().setSurface(ROW)).toBe(true);
    commands.exitComponent();
    expect(editor.getState().surface).toEqual(PAGE);
    expect(selection.getState().selected).toEqual([]);
  });

  it('keeps only A’s entry after ⌘Z from B back to A', () => {
    const { editor, commands, entered } = setup({ doc: nestedDocument() });
    commands.activate('inst1');
    editor.getState().dispatch({ t: 'setText', id: 'inner', text: 'in A' });
    commands.activate('nb');
    editor.getState().dispatch({ t: 'setText', id: 'badge_t', text: 'in B' });
    editor.getState().undo();
    editor.getState().undo();
    expect(editor.getState().surface).toEqual(ROW);
    expect(entered()).toEqual([[PAGE, 'cmp_row', 'inst1']]);
  });

  it('entriesFor: empty for the page and for a component no entry entered', () => {
    const stack = [
      { from: PAGE, component: 'cmp_row', instance: 'inst1' },
      { from: ROW, component: 'cmp_badge', instance: 'nb' },
    ];
    expect(entriesFor(stack, PAGE)).toEqual([]);
    expect(entriesFor(stack, LEAF)).toEqual([]);
    expect(entriesFor(stack, ROW)).toEqual([stack[0]]);
    expect(entriesFor([], BADGE)).toEqual([]);
  });
});

describe('the root of an original', () => {
  it('can be selected and styled, but Delete, ⌘D and arrows leave the document as it was', () => {
    const { editor, selection, session, commands } = setup();
    commands.activate('inst1');
    selection.getState().select(['row']);
    const styled = editor.getState().dispatch({
      t: 'setStyle',
      id: 'row',
      patch: { background: '#ff0000' },
    });
    expect(styled.ok).toBe(true);
    const before = editor.getState().doc;
    commands.deleteSelection();
    expect(session.getState().message).toBe(ROOT_DELETE_MESSAGE);
    commands.duplicate();
    commands.nudge('ArrowDown', false);
    commands.nudge('ArrowRight', true);
    expect(editor.getState().doc).toBe(before);
    expect(selection.getState().selected).toEqual(['row']);
  });

  it('refuses a delete of the root together with other nodes, and a page root stays unselectable by Escape', () => {
    const { editor, selection, session, commands } = setup();
    commands.activate('inst1');
    selection.getState().select(['inner', 'row']);
    const before = editor.getState().doc;
    commands.deleteSelection();
    expect(editor.getState().doc).toBe(before);
    expect(session.getState().message).toBe(ROOT_DELETE_MESSAGE);
    commands.exitComponent();
    selection.getState().select(['label']);
    commands.escape();
    expect(selection.getState().selected).toEqual([]);
  });
});

describe('an original whose root is a leaf', () => {
  it('Enter on a palette item inserts nothing and says why', () => {
    const { editor, selection, session, commands } = setup({ doc: nestedDocument() });
    commands.activate('inst_leaf');
    expect(editor.getState().surface).toEqual(LEAF);
    const before = editor.getState().doc;
    expect(commands.insertFromPalette('@linkly/ui-kit/Button')).toBeNull();
    selection.getState().select(['leaf']);
    expect(commands.insertFromPalette('@linkly/ui-kit/Button')).toBeNull();
    expect(
      commands.insertFromPalette('@linkly/ui-kit/Button', { parent: 'leaf', index: 0 }),
    ).toBeNull();
    expect(editor.getState().doc).toBe(before);
    expect(session.getState().message).toBe(ROOT_NOT_CONTAINER_MESSAGE);
  });

  it('double-click and Enter edit its text in place, kept as one undo step', () => {
    const { editor, selection, commands, bridge } = setup({ doc: nestedDocument() });
    commands.activate('inst_leaf');
    expect(commands.activate('leaf')).toBe(true);
    expect(bridge.startTextEdit).toHaveBeenLastCalledWith('leaf');
    expect(selection.getState()).toMatchObject({ selected: ['leaf'], editingText: 'leaf' });
    commands.finishTextEdit({ id: 'leaf', text: 'Changed', committed: true });
    expect(editor.getState().doc.nodes['leaf']?.text).toBe('Changed');
    expect(editor.getState().undoStack).toHaveLength(1);
    expect(editor.getState().undo().ok).toBe(true);
    expect(editor.getState().doc.nodes['leaf']?.text).toBe('Leaf');
    expect(editor.getState().surface).toEqual(LEAF);

    // Enter: activate with the root selected.
    selection.getState().select(['leaf']);
    expect(commands.activate()).toBe(true);
    expect(bridge.startTextEdit).toHaveBeenCalledTimes(2);
  });

  it('a page root stays out of an in-place text edit, even a text one', () => {
    const doc = componentDocument();
    doc.nodes = { root: { ...doc.nodes['label']!, id: 'root' } };
    doc.components = {};
    const { selection, commands, bridge } = setup({ doc });
    expect(commands.startTextEdit('root')).toBe(false);
    expect(commands.activate('root')).toBe(false);
    expect(bridge.startTextEdit).not.toHaveBeenCalled();
    expect(selection.getState().editingText).toBeNull();
  });

  it('a refused drop says why only there, not on a container original or the page', () => {
    const { session, commands } = setup({ doc: nestedDocument() });
    commands.noteDropRefused();
    expect(session.getState().message).toBeNull();
    commands.activate('inst1');
    commands.noteDropRefused();
    expect(session.getState().message).toBeNull();
    commands.exitComponent();
    commands.activate('inst_leaf');
    commands.noteDropRefused();
    expect(session.getState().message).toBe(ROOT_NOT_CONTAINER_MESSAGE);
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

  it('names the prop when only an ancestor of its target is deleted', () => {
    const { editor } = setup();
    const { doc, getParent } = editor.getState();
    expect(propTargetMessage(doc, 'cmp_row', ['row'], getParent)).toBe(PROP_MESSAGE);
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
    selection.getState().select(['box', 'name']);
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

describe('a text edit that ends on another surface', () => {
  it('ends the edit without an op when its node is no longer under the shown root', () => {
    const { editor, selection, commands } = setup();
    commands.activate('inst1');
    expect(commands.startTextEdit('inner')).toBe(true);
    // Another panel switches back to the page while the edit is open.
    expect(editor.getState().setSurface(PAGE)).toBe(true);
    selection.getState().setEditingText('inner');
    commands.finishTextEdit({ id: 'inner', text: 'Late', committed: true });
    expect(selection.getState().editingText).toBeNull();
    expect(editor.getState().doc.nodes['inner']?.text).toBe('Inner');
    expect(editor.getState().undoStack).toHaveLength(0);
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
    expect(editor.getState().setSurface(PAGE)).toBe(true);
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
