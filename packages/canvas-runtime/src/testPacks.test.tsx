// @vitest-environment jsdom
/// <reference types="vite/client" />
// The hand-written packs in test-packs/ (also served by the editor e2e), run
// through the real runtime: their pack.json passes the schema, their code
// exports what it names, and their hashes are computed here.
import type { CanvasNode } from '@linkly/ir';
import { createRegistry } from '@linkly/registry';
import { UI_KIT_CSS, uiKitPack } from '@linkly/ui-kit';
import { act } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import alphaCode from '../test-packs/alpha/pack.js?raw';
import alphaData from '../test-packs/alpha/pack.json';
import betaCss from '../test-packs/beta/pack.css?raw';
import betaCode from '../test-packs/beta/pack.js?raw';
import betaData from '../test-packs/beta/pack.json';
import { sha256Hex } from './packLoader';
import { message, type PackFiles, type RuntimeMessage } from './protocol';
import { startRuntime, type Runtime } from './runtime';

const EDITOR = 'http://editor.test';
const hash = (text: string) => sha256Hex(new TextEncoder().encode(text));

/**
 * Runs the code string itself as a module, like the runtime's Blob URL
 * import: Node's loader takes a data: URL (jsdom has no Blob URL import).
 */
const importCode = vi.fn(
  async (code: string): Promise<unknown> =>
    (await import(
      /* @vite-ignore */ `data:text/javascript,${encodeURIComponent(code)}`
    )) as unknown,
);

const instance = (id: string, pack: string, name: string, props = {}): CanvasNode => ({
  id,
  kind: 'instance',
  component: { source: 'pack', pack, name },
  props,
  layout: { mode: 'none' },
  style: {},
  children: [],
});

const DOC = {
  schemaVersion: 1 as const,
  pages: { home: { id: 'home', name: 'Home', route: '/', root: 'root' } },
  nodes: {
    root: {
      id: 'root',
      kind: 'frame' as const,
      props: {},
      layout: { mode: 'free' as const },
      style: {},
      children: ['a', 'b'],
    },
    a: instance('a', 'alpha', 'AlphaCard', { title: '알파' }),
    b: instance('b', 'beta', 'BetaBadge', { label: '베타' }),
  },
  components: {},
  tokens: { 'color.primary': { type: 'color' as const, value: '#aa0000' } },
};

async function packFiles(): Promise<PackFiles[]> {
  return [
    {
      id: 'alpha',
      ref: { version: alphaData.version, adapter: '1.0.0', sha256: await hash(alphaCode) },
      code: alphaCode,
      data: alphaData,
    },
    {
      id: 'beta',
      ref: {
        version: betaData.version,
        adapter: '1.0.0',
        sha256: await hash(betaCode),
        cssSha256: await hash(betaCss),
      },
      code: betaCode,
      css: betaCss,
      data: betaData,
    },
  ];
}

let runtime: Runtime | null = null;

beforeEach(() => {
  importCode.mockClear();
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
});

afterEach(() => {
  act(() => runtime?.dispose());
  runtime = null;
  document.body.replaceChildren();
  document.head.replaceChildren();
  vi.restoreAllMocks();
});

function start() {
  const posted: RuntimeMessage[] = [];
  const parent = { postMessage: (data: RuntimeMessage) => posted.push(data) };
  const container = document.createElement('div');
  document.body.append(container);
  const registry = createRegistry();
  registry.registerPack(uiKitPack);
  act(() => {
    runtime = startRuntime({
      win: window,
      parent,
      editorOrigin: EDITOR,
      nonce: 'n',
      container,
      registry,
      extraCss: UI_KIT_CSS,
      packs: { importCode },
    });
  });
  const send = (body: Parameters<typeof message>[0]) => {
    const event = new MessageEvent('message', { data: message(body), origin: EDITOR });
    Object.defineProperty(event, 'source', { value: parent });
    act(() => {
      window.dispatchEvent(event);
    });
  };
  const answer = async (count: number) => {
    await act(async () => {
      await vi.waitFor(() =>
        expect(posted.filter((m) => m.type === 'packsLoaded')).toHaveLength(count),
      );
    });
    return posted.filter((m) => m.type === 'packsLoaded')[count - 1] as Extract<
      RuntimeMessage,
      { type: 'packsLoaded' }
    >;
  };
  send({ type: 'load', doc: DOC, rootId: 'root', docVersion: 0, loadId: 1 });
  return { container, send, answer };
}

it('loads both test packs: palette, Provider with the token theme, and the CSS', async () => {
  const { container, send, answer } = start();
  send({ type: 'loadPacks', packs: await packFiles() });
  const reply = await answer(1);
  expect(reply.failed).toEqual([]);
  expect(reply.loaded).toEqual(['alpha', 'beta']);
  const names = reply.palette.map((entry) => `${entry.pack}/${entry.name}`);
  expect(names).toEqual(
    expect.arrayContaining(['alpha/AlphaCard', 'beta/BetaBadge', 'beta/BetaNote']),
  );
  const provider = container.querySelector('[data-alpha-provider]');
  expect(provider?.getAttribute('data-alpha-primary')).toBe('#aa0000');
  expect(provider?.querySelector('[data-alpha-card]')?.textContent).toBe('알파');
  expect(provider?.querySelector('[data-beta-badge]')?.textContent).toBe('베타');
  expect(document.head.querySelector('style[data-lc-pack="beta"]')?.textContent).toBe(betaCss);
});

it('refuses beta with one character changed and still loads alpha', async () => {
  const { container, send, answer } = start();
  const [alpha, beta] = await packFiles();
  send({ type: 'loadPacks', packs: [alpha!, { ...beta!, code: `${beta!.code} ` }] });
  const reply = await answer(1);
  expect(reply.loaded).toEqual(['alpha']);
  expect(reply.failed.map(({ id, code }) => [id, code])).toEqual([['beta', 'HASH_MISMATCH']]);
  expect(importCode).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[data-beta-badge]')).toBeNull();
  expect(container.textContent).toContain('없는 컴포넌트: beta/BetaBadge');
});

it('draws a project with no packs as before: no Provider, no pack style', async () => {
  const { container, send, answer } = start();
  send({ type: 'loadPacks', packs: [] });
  const reply = await answer(1);
  expect(reply).toMatchObject({ loaded: [], failed: [] });
  expect(reply.palette.every((entry) => entry.pack === '@linkly/ui-kit')).toBe(true);
  expect(container.querySelector('[data-alpha-provider]')).toBeNull();
  expect(document.head.querySelector('style[data-lc-pack]')).toBeNull();
});
