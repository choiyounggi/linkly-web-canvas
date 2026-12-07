import type { CanvasDocument } from '@linkly/ir';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { EditingAllowedContext } from '../shell/editingAllowed';
import { createEditorStore, EditorStoreProvider } from '../store';
import type { CodegenClient, ZipOutcome } from './codegenClient';
import { downloadZip, ZIP_FILE_NAME, ZipExportButton } from './ZipExportButton';

/** A client whose zip answers when the test calls `finish`. */
function heldZip() {
  let finish: (outcome: ZipOutcome) => void = () => {};
  const zip = vi.fn<(doc: CanvasDocument) => Promise<ZipOutcome>>(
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
    expect(held.zip).toHaveBeenCalledWith(store.getState().doc);
    expect(button().textContent).toBe('내보내는 중…');
    expect(button().disabled).toBe(true);

    const bytes = new Uint8Array([80, 75]);
    await held.finish({ id: 1, ok: true, zip: bytes });
    expect(save).toHaveBeenCalledWith(bytes);
    expect(button().textContent).toBe('zip 내보내기');
    expect(button().disabled).toBe(false);
    expect(screen.queryByTestId('zip-export-error')).toBeNull();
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
    expect(error.textContent).toBe('node n_x uses a/B');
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
  it('downloads the bytes as linkly-app.zip through a Blob URL and frees the URL', async () => {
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

    downloadZip(new Uint8Array([1, 2, 3]));
    expect(clicked).toHaveLength(1);
    expect(clicked[0]?.download).toBe(ZIP_FILE_NAME);
    expect(clicked[0]?.getAttribute('href')).toBe('blob:zip-1');
    expect(clicked[0]?.isConnected).toBe(false);
    expect(created[0]?.size).toBe(3);
    expect(created[0]?.type).toBe('application/zip');
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:zip-1'));
  });

  it('downloads an empty zip too (0 bytes is still a file)', () => {
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:zip-2');
    stubBlobUrls(createObjectURL, vi.fn());
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    downloadZip(new Uint8Array(0));
    expect(createObjectURL.mock.calls[0]?.[0].size).toBe(0);
  });
});
