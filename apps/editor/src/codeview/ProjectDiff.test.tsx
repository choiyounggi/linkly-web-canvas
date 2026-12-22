import { applyOps, type CanvasDocument } from '@linkly/ir';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canvasStore, initialCanvasState } from '../canvas/canvasStore';
import { smallDocument } from '../store/testDocument';
import { createCodegenClient, inlinePort, type CodegenClient } from './codegenClient';
import { errorText } from './errorText';
import { handleRequest } from './handleRequest';
import { ProjectDiff } from './ProjectDiff';
import type { CodeFile } from './protocol';

const wider = (doc: CanvasDocument, width: number): CanvasDocument =>
  applyOps(doc, [{ t: 'setStyle', id: 'a', patch: { width } }]).doc;

/** Generates one file per node of the document: its style as JSON. */
function nodeFilesClient() {
  const generate = vi.fn<CodegenClient['generate']>(async (doc) => ({
    id: 1,
    ok: true,
    files: Object.values(doc.nodes).map((node): CodeFile => ({
      path: `${node.id}.json`,
      content: `${JSON.stringify(node.style)}\n`,
      kind: 'generated',
    })),
    views: {},
  }));
  const client: CodegenClient = { generate, zip: () => Promise.reject(new Error('unused')) };
  return { client, generate };
}

beforeEach(() => {
  canvasStore.setState(initialCanvasState());
});
afterEach(() => {
  canvasStore.setState(initialCanvasState());
});

describe('ProjectDiff', () => {
  it('lists added, removed and changed files, a changed one with its lines', async () => {
    const before = smallDocument();
    const after = applyOps(wider(before, 200), [
      { t: 'remove', id: 'b' },
      {
        t: 'insert',
        parent: 'root',
        index: 0,
        nodes: [{ ...before.nodes['b']!, id: 'c' }],
      },
    ]).doc;
    render(<ProjectDiff client={nodeFilesClient().client} before={before} after={after} />);
    expect(screen.getByTestId('project-diff-loading')).toBeTruthy();

    const files = await screen.findAllByTestId('project-diff-file');
    expect(files.map((f) => [f.dataset['path'], f.dataset['status']])).toEqual([
      ['a.json', 'changed'],
      ['b.json', 'removed'],
      ['c.json', 'added'],
    ]);
    expect(files.map((f) => f.querySelector('p')?.textContent)).toEqual([
      'a.json변경',
      'b.json삭제',
      'c.json추가',
    ]);
    expect(screen.getByLabelText('a.json 변경 내용').textContent).toBe(
      '@@ -1,1 +1,1 @@\n-{}\n+{"width":200}\n',
    );
  });

  it('shows the width line of the real generator', async () => {
    const before = wider(smallDocument(), 100);
    const client = createCodegenClient(inlinePort(handleRequest));
    render(<ProjectDiff client={client} before={before} after={wider(before, 240)} />);
    const files = await screen.findAllByTestId('project-diff-file', {}, { timeout: 10_000 });
    const text = files.map((f) => f.textContent).join('');
    expect(text).toMatch(/-.*width.*100/);
    expect(text).toMatch(/\+.*width.*240/);
  }, 15_000);

  it('says so when the code did not change', async () => {
    const doc = smallDocument();
    render(<ProjectDiff client={nodeFilesClient().client} before={doc} after={doc} />);
    expect((await screen.findByTestId('project-diff-empty')).textContent).toBe(
      '생성 코드가 바뀌지 않았습니다',
    );
    expect(screen.queryByTestId('project-diff-file')).toBeNull();
  });

  it.each(['before', 'after'] as const)(
    'shows the generator’s error in place of the diff when the %s document fails',
    async (side) => {
      const before = smallDocument();
      const after = wider(before, 200);
      const { client, generate } = nodeFilesClient();
      const working = generate.getMockImplementation()!;
      generate.mockImplementation(async (doc, packs) =>
        doc === (side === 'before' ? before : after)
          ? { id: 1, ok: false, error: { code: 'PACK_NOT_PINNED', message: 'mui 1.0.0' } }
          : working(doc, packs),
      );
      render(<ProjectDiff client={client} before={before} after={after} />);
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe(`${errorText('PACK_NOT_PINNED')}mui 1.0.0`);
      expect(screen.queryByTestId('project-diff-file')).toBeNull();
    },
  );

  it('waits for the packs to load, and compares again with them', async () => {
    canvasStore.setState({ packs: { mui: { state: 'loading' } } });
    const { client, generate } = nodeFilesClient();
    const doc = smallDocument();
    render(<ProjectDiff client={client} before={doc} after={doc} />);
    await act(async () => {});
    expect(generate).not.toHaveBeenCalled();

    const packs = [{ id: 'mui', version: '1.0.0', components: [], dependencies: {} }];
    act(() => canvasStore.setState({ packs: { mui: { state: 'loaded' } }, loadedPackData: packs }));
    await screen.findByTestId('project-diff-empty');
    expect(generate.mock.calls.map((call) => call[1])).toEqual([packs, packs]);
  });
});
