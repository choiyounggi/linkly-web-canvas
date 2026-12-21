import type { CanvasDocument, Op, PackRef } from '@linkly/ir';
import type { ComponentManifest, ComponentPack, PropSpec } from '@linkly/registry';
import { describe, expect, it, vi } from 'vitest';
import { createEditorStore } from '../store';
import { frame, smallDocument } from '../store/testDocument';
import {
  dispatchUpgrade,
  impactRows,
  planUpgrade,
  problemText,
  removedBlockText,
  upgradeLabel,
  upgradeOps,
} from './packUpgrade';
import { upgradeImpact } from '@linkly/registry';

const OLD: PackRef = { version: '1.0.0', adapter: '1.0.0', sha256: 'a'.repeat(64) };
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
  manifest('AlphaCard', {
    title: { type: 'text' },
    tone: { type: 'enum', options: ['plain', 'loud'], default: 'plain' },
    size: { type: 'enum', options: ['s', 'm'] },
  }),
  manifest('AlphaBadge', {}),
]);
/** title gone, tone loses loud (default plain), size loses s (no default), AlphaBadge kept. */
const AFTER = packOf('1.1.0', [
  manifest('AlphaCard', {
    tone: { type: 'enum', options: ['plain'], default: 'plain' },
    size: { type: 'enum', options: ['m'] },
  }),
  manifest('AlphaBadge', {}),
]);

const card = (id: string, props: CanvasDocument['nodes'][string]['props'] = {}) =>
  frame(id, {
    kind: 'instance',
    component: { source: 'pack', pack: 'alpha', name: 'AlphaCard' },
    props,
    layout: { mode: 'none' },
  });

/** Home: card1 (title, tone loud, size s), card2 (nothing set), badge; Hero original: card3. */
function upgradeDocument(): CanvasDocument {
  const doc = smallDocument();
  doc.packs = { alpha: OLD };
  doc.nodes.card1 = card('card1', { title: '안녕', tone: 'loud', size: 's' });
  doc.nodes.card2 = card('card2');
  doc.nodes.badge = frame('badge', {
    kind: 'instance',
    component: { source: 'pack', pack: 'alpha', name: 'AlphaBadge' },
    layout: { mode: 'none' },
  });
  doc.nodes.root = { ...doc.nodes.root!, children: ['a', 'b', 'label', 'card1', 'card2', 'badge'] };
  doc.nodes.croot = frame('croot', { children: ['card3'] });
  doc.nodes.card3 = card('card3', { title: '안쪽' });
  doc.components = { hero: { id: 'hero', name: 'Hero', root: 'croot', props: [] } };
  return doc;
}

const plan = (after = AFTER) =>
  planUpgrade({ id: 'alpha', label: 'Alpha', ref: NEW, before: BEFORE, after });

describe('upgradeOps', () => {
  it('pins the new build first, then one setProps per node with values to clear or replace', () => {
    const doc = upgradeDocument();
    const p = plan();
    const ops = upgradeOps(p, upgradeImpact(doc, 'alpha', p.diff));
    expect(ops).toEqual<Op[]>([
      { t: 'setPack', id: 'alpha', ref: NEW },
      { t: 'setProps', id: 'card1', patch: { title: null, tone: 'plain', size: null } },
      { t: 'setProps', id: 'card3', patch: { title: null } },
    ]);
  });

  it('is only the setPack when no node is affected', () => {
    const p = plan(BEFORE);
    expect(upgradeOps(p, [])).toEqual([{ t: 'setPack', id: 'alpha', ref: NEW }]);
  });
});

describe('dispatchUpgrade', () => {
  it('sends setPack and the cleanup as one dispatch with the label; one undo brings both back', async () => {
    const editor = createEditorStore({ doc: upgradeDocument() });
    const dispatch = vi.spyOn(editor.getState(), 'dispatch');
    const p = plan();
    const label = upgradeLabel('alpha', p.from, p.to);
    expect(label).toBe('팩 업그레이드: alpha 1.0.0 → 1.1.0');

    expect(await dispatchUpgrade(editor, p, label)).toEqual({ ok: true });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[1]).toEqual({ label });
    expect((dispatch.mock.calls[0]?.[0] as Op[]).map((op) => op.t)).toEqual([
      'setPack',
      'setProps',
      'setProps',
    ]);
    const after = editor.getState();
    expect(after.doc.packs).toEqual({ alpha: NEW });
    expect(after.doc.nodes.card1?.props).toEqual({ tone: 'plain' });
    expect(after.doc.nodes.card3?.props).toEqual({});
    expect(after.undoStack).toHaveLength(1);
    expect(after.undoStack[0]?.label).toBe(label);

    expect(editor.getState().undo().ok).toBe(true);
    const undone = editor.getState().doc;
    expect(undone.packs).toEqual({ alpha: OLD });
    expect(undone.nodes.card1?.props).toEqual({ title: '안녕', tone: 'loud', size: 's' });
    expect(undone.nodes.card3?.props).toEqual({ title: '안쪽' });
  });

  it('refuses, sending nothing, while a node uses a component the new version does not have', async () => {
    const editor = createEditorStore({ doc: upgradeDocument() });
    const without = packOf('1.1.0', [AFTER.components[0]!.manifest]);
    const p = plan(without);
    const dispatch = vi.spyOn(editor.getState(), 'dispatch');
    expect(await dispatchUpgrade(editor, p, 'x')).toEqual({ ok: false, blocked: 1 });
    expect(dispatch).not.toHaveBeenCalled();
    expect(editor.getState().doc.packs).toEqual({ alpha: OLD });
    expect(removedBlockText(1)).toBe(
      '새 버전에 없는 컴포넌트를 쓰는 노드가 1개 있습니다. 먼저 지우거나 바꾸세요',
    );
  });

  it('gives the op error as the reason when the store refuses the dispatch', async () => {
    const editor = createEditorStore({ doc: upgradeDocument() });
    const bad = planUpgrade({
      id: 'alpha',
      label: 'Alpha',
      ref: { ...NEW, sha256: 'not a hash' },
      before: BEFORE,
      after: AFTER,
    });
    const result = await dispatchUpgrade(editor, bad, 'x');
    expect(result.ok).toBe(false);
    expect('reason' in result && result.reason).toMatch(/sha256/);
    expect(editor.getState().doc.packs).toEqual({ alpha: OLD });
  });
});

describe('impactRows and problemText', () => {
  it('names each node by layer name or component, with its page or component original', () => {
    const doc = upgradeDocument();
    doc.nodes.card1 = { ...doc.nodes.card1!, meta: { name: '첫 카드' } };
    const p = plan();
    const rows = impactRows(doc, upgradeImpact(doc, 'alpha', p.diff), p.after);
    expect(rows).toEqual([
      {
        nodeId: 'card1',
        name: '첫 카드',
        place: 'Home',
        surface: { kind: 'page' },
        problems: [
          '속성 title이(가) 없어져 값을 지웁니다',
          // Removed props, then enum options, each by prop name.
          '속성 size의 선택지 s이(가) 없어져 값을 지웁니다',
          '속성 tone의 선택지 loud이(가) 없어져 plain(으)로 바꿉니다',
        ],
      },
      {
        nodeId: 'card3',
        name: 'AlphaCard',
        place: '컴포넌트 Hero',
        surface: { kind: 'component', id: 'hero' },
        problems: ['속성 title이(가) 없어져 값을 지웁니다'],
      },
    ]);
  });

  it('has a sentence for a removed component, a retyped prop and a removed slot', () => {
    expect(problemText({ kind: 'component-removed' }, 'AlphaBadge', AFTER)).toBe(
      '새 버전에 AlphaBadge이(가) 없습니다',
    );
    expect(
      problemText({ kind: 'prop-type-changed', prop: 'n', from: 'number', to: 'text' }, 'X', AFTER),
    ).toBe('속성 n의 종류가 number에서 text(으)로 바뀌어 값을 지웁니다');
    expect(problemText({ kind: 'slot-removed', slot: 'children' }, 'X', AFTER)).toBe(
      '슬롯 children의 자식이 화면에서 빠집니다',
    );
  });

  it('gives no rows for an empty impact', () => {
    expect(impactRows(upgradeDocument(), [], AFTER)).toEqual([]);
  });
});
