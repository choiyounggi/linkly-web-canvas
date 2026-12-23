// A past version shown over the real store and persistence with a server in
// memory (testHistoryServer): opening, what it blocks, and coming back.
import type { CanvasDocument, Op } from '@linkly/ir';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canvasStore, initialCanvasState } from '../canvas/canvasStore';
import type { CodegenClient } from '../codeview/codegenClient';
import { InspectorPanel } from '../inspector/InspectorPanel';
import type { Persistence, Version } from '../persistence';
import { selectionStore } from '../selection/selectionStore';
import { EditorStoreProvider } from '../store';
import { frame } from '../store/testDocument';
import { EDIT_IN_PROGRESS } from './changeSetHistory';
import { VIEWING_BLOCKED } from './editingAllowed';
import { EditorShell } from './EditorShell';
import { historyProject } from './testHistoryServer';
import {
  cancelOpening,
  closeVersion,
  openVersion,
  VERSION_NOT_OPENED_UNSAVED,
} from './versionView';

const width = (id: string, value: number): Op => ({
  t: 'setStyle',
  id,
  patch: { width: value },
});

/** A project where label was 100 wide at version v1 and is 200 wide now. */
async function setup() {
  const project = await historyProject();
  await project.edit('첫 너비', width('label', 100));
  const v1 = await project.persistence.createVersion('v1');
  await project.edit('새 너비', width('label', 200));
  project.server.requests.length = 0;
  const shownWidth = () => project.store.getState().doc.nodes['label']?.style.width;
  const sent = () => project.server.requests.filter((request) => request.startsWith('POST'));
  return { ...project, v1, shownWidth, sent };
}

/** Keeps the next getVersionDoc waiting until the returned function is called. */
function holdVersionDoc(persistence: Persistence): () => void {
  let release = () => {};
  const held = new Promise<void>((done) => {
    release = done;
  });
  const { getVersionDoc } = persistence;
  vi.spyOn(persistence, 'getVersionDoc').mockImplementationOnce(async (id) => {
    await held;
    return getVersionDoc(id);
  });
  return release;
}

const codegenClient: CodegenClient = {
  generate: vi.fn(async () => null),
  zip: vi.fn(async () => ({ id: 1, ok: true as const, zip: new Uint8Array() })),
};

/** The whole editor on `project`, with the runtime "ready". */
async function setupShell() {
  const project = await setup();
  render(
    <EditorStoreProvider store={project.store}>
      <EditorShell persistence={project.persistence} codegenClient={codegenClient} />
    </EditorStoreProvider>,
  );
  const rects = {
    root: { x: 0, y: 0, width: 1440, height: 600 },
    label: { x: 0, y: 0, width: 100, height: 40 },
  };
  act(() => {
    canvasStore.setState({ status: 'ready', rects, palette: [] });
    selectionStore.getState().select(['label']);
  });
  const open = (version: Version = project.v1) =>
    act(() => openVersion(project.persistence, project.store, version));
  return { ...project, open };
}

afterEach(() => {
  vi.restoreAllMocks();
  act(() => {
    selectionStore.getState().clear();
    canvasStore.setState(initialCanvasState());
  });
});

describe('openVersion', () => {
  it('saves unsaved edits first, then shows the version’s document', async () => {
    const { store, persistence, server, v1, shownWidth } = await setup();
    store.getState().dispatch(width('label', 300));
    expect(await openVersion(persistence, store, v1)).toEqual({ ok: true });
    expect(server.requests).toEqual(['POST /ops', 'GET /versions/version-1']);
    expect(shownWidth()).toBe(100);
    expect(store.getState().viewing?.version).toEqual({ id: v1.id, name: 'v1', seq: 1 });
    closeVersion(store);
    expect(shownWidth()).toBe(300);
  });

  it('stays in editing when the save fails, without reading the version', async () => {
    const { store, persistence, server, v1, shownWidth } = await setup();
    server.failNext.set('POST /ops', 500);
    store.getState().dispatch(width('label', 300));
    expect(await openVersion(persistence, store, v1)).toEqual({
      ok: false,
      reason: VERSION_NOT_OPENED_UNSAVED,
    });
    expect(server.requests).toEqual(['POST /ops']);
    expect(store.getState().viewing).toBeNull();
    expect(shownWidth()).toBe(300);
    persistence.dispose();
  });

  it('saves an edit made while the version was on its way', async () => {
    const { store, persistence, server, v1, shownWidth } = await setup();
    const { getVersionDoc } = persistence;
    vi.spyOn(persistence, 'getVersionDoc').mockImplementationOnce(async (id) => {
      const doc = await getVersionDoc(id);
      store.getState().dispatch(width('label', 300));
      return doc;
    });
    expect(await openVersion(persistence, store, v1)).toEqual({ ok: true });
    expect(server.rows.at(-1)?.op).toEqual(width('label', 300));
    expect(persistence.hasUnsavedChanges()).toBe(false);
    closeVersion(store);
    expect(shownWidth()).toBe(300);
  });

  it('says why a version cannot be read, and stays in editing', async () => {
    const { store, persistence, v1 } = await setup();
    expect(await openVersion(persistence, store, { ...v1, id: 'gone' })).toEqual({
      ok: false,
      reason: '버전을 열지 못했습니다(404)',
    });
    expect(store.getState().viewing).toBeNull();
  });

  it.each([
    ['closing the shown version', closeVersion],
    ['cancelling', cancelOpening],
  ])('shows nothing after %s while the version was on its way', async (_label, stop) => {
    const { store, persistence, v1 } = await setup();
    const v2 = await persistence.createVersion('v2');
    await openVersion(persistence, store, v1);
    const release = holdVersionDoc(persistence);
    const opened = openVersion(persistence, store, v2);
    await vi.waitFor(() => expect(persistence.getVersionDoc).toHaveBeenCalled());
    stop(store);
    const { doc, viewing } = store.getState();
    release();
    expect(await opened).toBe('superseded');
    expect(store.getState().doc).toBe(doc);
    expect(store.getState().viewing).toBe(viewing);
    expect(viewing?.version.name).toBe(stop === closeVersion ? undefined : 'v1');
  });

  it('shows the version opened last, whichever arrives last', async () => {
    const { store, persistence, v1 } = await setup();
    const v2 = await persistence.createVersion('v2');
    const release = holdVersionDoc(persistence);
    const first = openVersion(persistence, store, v1);
    await vi.waitFor(() => expect(persistence.getVersionDoc).toHaveBeenCalled());
    expect(await openVersion(persistence, store, v2)).toEqual({ ok: true });
    release();
    expect(await first).toBe('superseded');
    expect(store.getState().viewing?.version.name).toBe('v2');
  });

  it('says nothing about a failure that arrives after it was cancelled', async () => {
    const { store, persistence, v1 } = await setup();
    const release = holdVersionDoc(persistence);
    const opened = openVersion(persistence, store, { ...v1, id: 'gone' });
    await vi.waitFor(() => expect(persistence.getVersionDoc).toHaveBeenCalled());
    cancelOpening(store);
    release();
    expect(await opened).toBe('superseded');
  });

  it('refuses during a drag', async () => {
    const { store, persistence, v1 } = await setup();
    store.getState().beginTransaction('이동');
    expect(await openVersion(persistence, store, v1)).toEqual({
      ok: false,
      reason: EDIT_IN_PROGRESS,
    });
    expect(store.getState().viewing).toBeNull();
  });
});

describe('while a version is shown', () => {
  it('shows the banner and the version; 편집으로 돌아가기 brings document, history and selection back', async () => {
    const user = userEvent.setup();
    const { store, open, shownWidth } = await setupShell();
    const before = store.getState();
    expect(screen.queryByTestId('version-banner')).toBeNull();

    await open();
    const banner = screen.getByTestId('version-banner');
    expect(banner.getAttribute('role')).toBe('status');
    expect(banner.textContent).toContain("버전 'v1' (#1) 보는 중 · 읽기 전용");
    expect(shownWidth()).toBe(100);
    act(() => selectionStore.getState().select(['a']));

    await user.click(screen.getByRole('button', { name: '편집으로 돌아가기' }));
    expect(screen.queryByTestId('version-banner')).toBeNull();
    expect(store.getState().doc).toBe(before.doc);
    expect(store.getState().undoStack).toEqual(before.undoStack);
    expect(selectionStore.getState().selected).toEqual(['label']);
    // Editing works again, on the document it came back to.
    fireEvent.keyDown(document.body, { key: 'z', code: 'KeyZ', metaKey: true });
    expect(shownWidth()).toBe(100);
    expect(store.getState().redoStack).toHaveLength(1);
  });

  it('ignores ⌘Z, ⇧⌘Z, Delete, arrows and ⌘D, and sends nothing', async () => {
    const { store, open, sent, persistence } = await setupShell();
    await open();
    const { doc, undoStack } = store.getState();
    for (const key of [
      { key: 'z', code: 'KeyZ', metaKey: true },
      { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true },
      { key: 'Delete', code: 'Delete' },
      { key: 'ArrowRight', code: 'ArrowRight' },
      { key: 'd', code: 'KeyD', metaKey: true },
    ]) {
      fireEvent.keyDown(document.body, key);
    }
    expect(store.getState().doc).toBe(doc);
    expect(store.getState().undoStack).toBe(undoStack);
    expect(await persistence.flush()).toBe(true);
    expect(sent()).toEqual([]);
  });

  it('selects on the canvas but neither drags nor resizes', async () => {
    const { store, open, sent, persistence } = await setupShell();
    act(() => store.getState().dispatch({ t: 'setLayout', id: 'root', layout: { mode: 'free' } }));
    await persistence.flush();
    const free = await persistence.createVersion('free');
    const before = sent().length;
    await open(free);
    const { doc } = store.getState();
    act(() => canvasStore.setState({ rects: { label: { x: 0, y: 0, width: 100, height: 40 } } }));
    act(() => selectionStore.getState().clear());
    const overlay = screen.getByTestId('canvas-overlay');
    const at = (x: number, y: number) => ({ clientX: x, clientY: y, button: 0, pointerId: 1 });
    fireEvent.pointerDown(overlay, at(5, 5));
    fireEvent.pointerUp(overlay, at(5, 5));
    expect(selectionStore.getState().selected).toEqual(['label']);
    expect(screen.queryByTestId('resize-handle-se')).toBeNull();

    fireEvent.pointerDown(overlay, at(5, 5));
    fireEvent.pointerMove(overlay, at(30, 30));
    fireEvent.pointerMove(overlay, at(60, 60));
    fireEvent.pointerUp(overlay, at(60, 60));
    expect(store.getState().doc).toBe(doc);
    expect(store.getState().transaction).toBeNull();
    expect(await persistence.flush()).toBe(true);
    expect(sent()).toHaveLength(before);
  });

  it('refuses a value typed into the property panel even when its input is not disabled', async () => {
    const user = userEvent.setup();
    const { store, persistence, v1, sent, shownWidth } = await setup();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    // No EditingAllowedContext here: only the store's dispatch stands in the way.
    render(
      <EditorStoreProvider store={store}>
        <InspectorPanel />
      </EditorStoreProvider>,
    );
    act(() => selectionStore.getState().select(['label']));
    await act(() => openVersion(persistence, store, v1));
    const input = document.querySelector<HTMLInputElement>('[data-field="style.width"] input')!;
    expect(input.disabled).toBe(false);
    await user.clear(input);
    await user.type(input, '777{Enter}');
    expect(shownWidth()).toBe(100);
    expect(await persistence.flush()).toBe(true);
    expect(sent()).toEqual([]);
    errors.mockRestore();
  });

  it('turns the edit controls off, but not selection, breakpoints or the zip, which gets the version', async () => {
    const user = userEvent.setup();
    const { store, open } = await setupShell();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x' }));
    URL.revokeObjectURL = () => {};
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await open();
    const versionDoc = store.getState().doc;
    const input = document.querySelector<HTMLInputElement>('[data-field="style.width"] input')!;
    expect(input.disabled).toBe(true);
    const item = screen.getByRole('button', { name: 'Stack' });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(item.title).toBe(VIEWING_BLOCKED);
    const register = screen.getByRole('button', { name: '컴포넌트 등록' });
    expect(register.getAttribute('aria-disabled')).toBe('true');
    expect(register.title).toBe(VIEWING_BLOCKED);
    expect(screen.getByTestId('extract-blocked').textContent).toBe(VIEWING_BLOCKED);

    await user.click(screen.getByRole('radio', { name: 'Tablet' }));
    expect(store.getState().breakpoint).toBe('tablet');
    await user.click(screen.getByRole('button', { name: 'zip 내보내기' }));
    expect(codegenClient.zip).toHaveBeenLastCalledWith(versionDoc, []);
  });

  it('after another tab changed the project, the next save conflicts and 다시 불러오기 loads it', async () => {
    const { store, persistence, server, v1, shownWidth } = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await openVersion(persistence, store, v1);
    server.addElsewhere(width('label', 999));
    closeVersion(store);
    expect(shownWidth()).toBe(200);
    store.getState().dispatch(width('label', 201));
    expect(await persistence.flush()).toBe(false);
    expect(persistence.getState().status).toBe('conflict');
    await persistence.reload();
    expect(shownWidth()).toBe(999);
    expect(store.getState().viewing).toBeNull();
  });
});

describe('closeVersion', () => {
  it('brings the state tab back although another node was selected in the version', async () => {
    const { store, open } = await setupShell();
    act(() => void store.getState().setInteractionState('hover'));
    await open();
    act(() => selectionStore.getState().select(['a']));
    expect(store.getState().interactionState).toBeNull();
    act(() => closeVersion(store));
    expect(selectionStore.getState().selected).toEqual(['label']);
    expect(store.getState().interactionState).toBe('hover');
  });

  it('does nothing when no version is shown', async () => {
    const { store } = await setup();
    const doc: CanvasDocument = store.getState().doc;
    selectionStore.getState().select(['label']);
    closeVersion(store);
    expect(store.getState().doc).toBe(doc);
    expect(selectionStore.getState().selected).toEqual(['label']);
  });

  it('selects nothing that was not selected before, also when the version had other nodes', async () => {
    const project = await historyProject();
    const { store, persistence, edit } = project;
    const v1 = await persistence.createVersion('v1');
    await edit('추가', { t: 'insert', parent: 'root', index: 0, nodes: [frame('new')] });
    selectionStore.getState().select(['new']);
    await openVersion(persistence, store, v1);
    selectionStore.getState().select(['a']);
    closeVersion(store);
    expect(selectionStore.getState().selected).toEqual(['new']);
  });
});
