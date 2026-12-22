import type { CanvasDocument, PackRef } from '@linkly/ir';
import type { ComponentManifest, ComponentPack, PropSpec } from '@linkly/registry';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { selectionStore } from '../selection/selectionStore';
import { createEditorStore, EditorStoreProvider } from '../store';
import { frame, smallDocument } from '../store/testDocument';
import { planUpgrade } from './packUpgrade';
import { PackUpgradeDialog } from './PackUpgradeDialog';

const NEW: PackRef = { version: '1.1.0', adapter: '1.0.0', sha256: 'b'.repeat(64) };
const manifest = (name: string, props: Record<string, PropSpec>): ComponentManifest => ({
  name,
  category: '알파',
  importPath: 'alpha-lib',
  props,
  style: { target: 'wrapper' },
  defaultSize: { width: 240, height: 'hug' },
  canHaveChildren: false,
});
const packOf = (version: string, manifests: ComponentManifest[]): ComponentPack<null> => ({
  id: 'alpha',
  version,
  components: manifests.map((m) => ({ component: null, manifest: m })),
  dependencies: {},
});
const BEFORE = packOf('1.0.0', [
  manifest('AlphaCard', { title: { type: 'text' } }),
  manifest('AlphaBadge', {}),
]);
const AFTER = packOf('1.1.0', [manifest('AlphaCard', {}), manifest('AlphaBadge', {})]);

const instance = (id: string, name: string, props: CanvasDocument['nodes'][string]['props']) =>
  frame(id, {
    kind: 'instance',
    component: { source: 'pack', pack: 'alpha', name },
    props,
    layout: { mode: 'none' },
  });

/** Home: card (title set, named "첫 카드"), badge; component Hero: inner card (title set). */
function makeDoc(): CanvasDocument {
  const doc = smallDocument();
  doc.packs = { alpha: { version: '1.0.0', adapter: '1.0.0', sha256: 'a'.repeat(64) } };
  doc.nodes.card = { ...instance('card', 'AlphaCard', { title: 'x' }), meta: { name: '첫 카드' } };
  doc.nodes.badge = instance('badge', 'AlphaBadge', {});
  doc.nodes.root = { ...doc.nodes.root!, children: ['a', 'b', 'label', 'card', 'badge'] };
  doc.nodes.croot = frame('croot', { children: ['inner'] });
  doc.nodes.inner = instance('inner', 'AlphaCard', { title: 'y' });
  doc.components = { hero: { id: 'hero', name: 'Hero', root: 'croot', props: [] } };
  return doc;
}

function setup(after = AFTER, { inline = false } = {}) {
  const editor = createEditorStore({ doc: makeDoc() });
  const plan = planUpgrade({ id: 'alpha', label: 'Alpha', ref: NEW, before: BEFORE, after });
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const opener = document.createElement('button');
  opener.textContent = 'opener';
  document.body.append(opener);
  openers.push(opener);
  opener.focus();
  const view = render(
    <EditorStoreProvider store={editor}>
      <div data-testid="host">
        <PackUpgradeDialog plan={plan} inline={inline} onConfirm={onConfirm} onCancel={onCancel} />
      </div>
    </EditorStoreProvider>,
  );
  return { editor, onConfirm, onCancel, opener, view };
}

const upgradeButton = () => screen.getByRole('button', { name: '업그레이드' });

const openers: HTMLElement[] = [];

afterEach(() => {
  act(() => selectionStore.getState().clear());
  for (const opener of openers.splice(0)) opener.remove();
});

describe('PackUpgradeDialog', () => {
  it('shows the versions and each affected node with its place and what happens', () => {
    setup();
    const dialog = screen.getByRole('dialog', { name: '팩 업그레이드' });
    expect(within(dialog).getByTestId('pack-upgrade-versions').textContent).toBe(
      'Alpha 1.0.0 → 1.1.0',
    );
    const rows = within(dialog).getAllByTestId('pack-upgrade-row');
    expect(rows.map((row) => row.textContent)).toEqual([
      '첫 카드Home속성 title이(가) 없어져 값을 지웁니다',
      'AlphaCard컴포넌트 Hero속성 title이(가) 없어져 값을 지웁니다',
    ]);
    expect(upgradeButton().getAttribute('aria-disabled')).toBeNull();
    // 취소 has focus first.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '취소' }));
  });

  it('selects the node of a clicked row, on its component surface, and stays open', async () => {
    const user = userEvent.setup();
    const { editor, onCancel } = setup();
    const rows = screen.getAllByTestId('pack-upgrade-row');
    await user.click(within(rows[1]!).getByRole('button'));
    expect(editor.getState().surface).toEqual({ kind: 'component', id: 'hero' });
    expect(selectionStore.getState().selected).toEqual(['inner']);
    await user.click(within(rows[0]!).getByRole('button'));
    expect(editor.getState().surface).toEqual({ kind: 'page' });
    expect(selectionStore.getState().selected).toEqual(['card']);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('blocks 업그레이드 with the reason while a node uses a removed component', async () => {
    const user = userEvent.setup();
    const { onConfirm } = setup(
      packOf('1.1.0', [manifest('AlphaCard', { title: { type: 'text' } })]),
    );
    expect(screen.getByTestId('pack-upgrade-blocked').textContent).toBe(
      '새 버전에 없는 컴포넌트를 쓰는 노드가 1개 있습니다. 먼저 지우거나 바꾸세요',
    );
    expect(upgradeButton().getAttribute('aria-disabled')).toBe('true');
    expect(upgradeButton().getAttribute('aria-describedby')).toBe(
      screen.getByTestId('pack-upgrade-blocked').id,
    );
    await user.click(upgradeButton());
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByTestId('pack-upgrade-row').textContent).toContain(
      '새 버전에 AlphaBadge이(가) 없습니다',
    );
  });

  it('says 영향받는 노드가 없습니다 when nothing changes, and 업그레이드 confirms', async () => {
    const user = userEvent.setup();
    const { onConfirm } = setup(BEFORE);
    expect(screen.getByTestId('pack-upgrade-empty').textContent).toBe('영향받는 노드가 없습니다');
    expect(screen.queryByTestId('pack-upgrade-row')).toBeNull();
    await user.click(upgradeButton());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('취소 and Escape cancel, and focus goes back to the opener', async () => {
    const user = userEvent.setup();
    const { onCancel, opener } = setup();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it('renders in document.body by default, and where it is when inline', () => {
    const first = setup();
    expect(within(screen.getByTestId('host')).queryByRole('dialog')).toBeNull();
    first.view.unmount();
    setup(AFTER, { inline: true });
    expect(within(screen.getByTestId('host')).getByRole('dialog')).toBeTruthy();
  });
});
