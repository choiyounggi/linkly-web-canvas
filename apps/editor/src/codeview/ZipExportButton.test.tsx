import type { CanvasDocument } from '@linkly/ir';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { canvasStore } from '../canvas/canvasStore';
import { EditingAllowedContext } from '../shell/editingAllowed';
import { createEditorStore, EditorStoreProvider } from '../store';
import type { CodegenClient, ZipOutcome } from './codegenClient';
import {
  downloadZip,
  ZIP_FILE_NAME,
  ZIP_URL_LIFETIME_MS,
  ZipExportButton,
} from './ZipExportButton';

/** A client whose zip answers when the test calls `finish`. */
function heldZip() {
  let finish: (outcome: ZipOutcome) => void = () => {};
  const zip = vi.fn<(doc: CanvasDocument, packs?: unknown) => Promise<ZipOutcome>>(
    () =>
      new Promise<ZipOutcome>((resolve) => {
        finish = resolve;
      }),
  );
  const client: CodegenClient = { generate: vi.fn(), zip };
  return { client, zip, finish: (outcome: ZipOutcome) => act(() => finish(outcome)) };
}

function renderButton(client: CodegenClient, allowed = true, save = vi.fn()) {
  const store = createEditorStore();
  render(
    <EditorStoreProvider store={store}>
      <EditingAllowedContext value={allowed}>
        <ZipExportButton client={client} save={save} />
      </EditingAllowedContext>
    </EditorStoreProvider>,
  );
  return { store, save };
}

const button = () => screen.getByRole('button') as HTMLButtonElement;

describe('ZipExportButton', () => {
  it('zips the current document, shows 내보내는 중… meanwhile, and saves the bytes', async () => {
    const user = userEvent.setup();
    const held = heldZip();
    const { store, save } = renderButton(held.client);
    expect(button().textContent).toBe('zip 내보내기');
    await user.click(button());
    // No pack loaded in the canvas: no pack data.
    expect(held.zip).toHaveBeenCalledWith(store.getState().doc, []);
    expect(button().textContent).toBe('내보내는 중…');
    expect(button().disabled).toBe(true);

    const bytes = new Uint8Array([80, 75]);
    await held.finish({ id: 1, ok: true, zip: bytes });
    expect(save).toHaveBeenCalledWith(bytes);
    expect(button().textContent).toBe('zip 내보내기');
    expect(button().disabled).toBe(false);
    expect(screen.queryByTestId('zip-export-error')).toBeNull();
  });

  it('zips with the data of the packs the canvas loaded', async () => {
    const user = userEvent.setup();
    const held = heldZip();
    const { store } = renderButton(held.client);
    const pack = { id: 'alpha', version: '1.0.0', components: [], dependencies: {} };
    canvasStore.setState({ loadedPackData: [pack] });
    try {
      await user.click(button());
      expect(held.zip).toHaveBeenCalledWith(store.getState().doc, [pack]);
    } finally {
      canvasStore.setState({ loadedPackData: [] });
    }
  });

  it('is disabled with 팩을 불러오는 중입니다 while a pinned pack has no loaded data', () => {
    const held = heldZip();
    act(() => canvasStore.setState({ packs: { alpha: { state: 'loading' } }, loadedPackData: [] }));
    try {
      renderButton(held.client);
      expect(button().disabled).toBe(true);
      expect(button().title).toBe('팩을 불러오는 중입니다');
      fireEvent.click(button());
      expect(held.zip).not.toHaveBeenCalled();
    } finally {
      act(() => canvasStore.setState({ packs: {}, loadedPackData: [] }));
    }
    expect(button().disabled).toBe(false);
    expect(button().title).toBe('');
  });

  it('shows the failure next to the button and clears it on the next try', async () => {
    const user = userEvent.setup();
    const held = heldZip();
    const { save } = renderButton(held.client);
    await user.click(button());
    await held.finish({
      id: 1,
      ok: false,
      error: { code: 'COMPONENT_NOT_FOUND', message: 'node n_x uses a/B', nodeId: 'n_x' },
    });
    const error = screen.getByTestId('zip-export-error');
    // The code tab's sentence; the generator's own text is the tooltip.
    expect(error.textContent).toBe('등록되지 않은 컴포넌트를 쓰는 노드가 있습니다.');
    expect(error.title).toBe('node n_x uses a/B');
    expect(error.getAttribute('role')).toBe('alert');
    expect(save).not.toHaveBeenCalled();

    await user.click(button());
    expect(screen.queryByTestId('zip-export-error')).toBeNull();
  });

  it('is disabled while the project cannot be edited (loading or failed)', () => {
    const held = heldZip();
    renderButton(held.client, false);
    expect(button().disabled).toBe(true);
    expect(held.zip).not.toHaveBeenCalled();
  });

  it('frees the download URL 40 s after the download, not before', async () => {
    vi.useFakeTimers();
    try {
      const release = vi.fn();
      const held = heldZip();
      renderButton(
        held.client,
        true,
        vi.fn(() => release),
      );
      fireEvent.click(button());
      await held.finish({ id: 1, ok: true, zip: new Uint8Array([1]) });
      await act(() => vi.advanceTimersByTimeAsync(39_000));
      expect(release).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(release).toHaveBeenCalledTimes(1);
      expect(ZIP_URL_LIFETIME_MS).toBe(40_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('frees a URL still held at once when the button goes away, and only once', async () => {
    vi.useFakeTimers();
    try {
      const release = vi.fn();
      const held = heldZip();
      const store = createEditorStore();
      const view = render(
        <EditorStoreProvider store={store}>
          <ZipExportButton client={held.client} save={() => release} />
        </EditorStoreProvider>,
      );
      fireEvent.click(button());
      await held.finish({ id: 1, ok: true, zip: new Uint8Array([1]) });
      view.unmount();
      expect(release).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(40_000));
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

/** jsdom has no Blob URLs: a URL class with them, put back by setup.ts's unstubAllGlobals. */
function stubBlobUrls(create: (blob: Blob) => string, revoke: (url: string) => void) {
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = create;
      static override revokeObjectURL = revoke;
    },
  );
}

describe('downloadZip', () => {
  it('downloads the bytes as linkly-app.zip through a Blob URL, freed only by what it returns', () => {
    const created: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      created.push(blob);
      return 'blob:zip-1';
    });
    const revokeObjectURL = vi.fn();
    stubBlobUrls(createObjectURL, revokeObjectURL);
    const clicked: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(this);
    });

    const release = downloadZip(new Uint8Array([1, 2, 3]));
    expect(clicked).toHaveLength(1);
    expect(clicked[0]?.download).toBe(ZIP_FILE_NAME);
    expect(clicked[0]?.getAttribute('href')).toBe('blob:zip-1');
    expect(clicked[0]?.isConnected).toBe(false);
    expect(created[0]?.size).toBe(3);
    expect(created[0]?.type).toBe('application/zip');
    expect(revokeObjectURL).not.toHaveBeenCalled();
    release();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:zip-1');
  });

  it('downloads an empty zip too (0 bytes is still a file)', () => {
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:zip-2');
    stubBlobUrls(createObjectURL, vi.fn());
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    downloadZip(new Uint8Array(0));
    expect(createObjectURL.mock.calls[0]?.[0].size).toBe(0);
  });
});
