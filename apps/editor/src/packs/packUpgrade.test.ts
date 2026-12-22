import { resolveInstance, type CanvasDocument, type Op, type PackRef } from '@linkly/ir';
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
    const ops = upgradeOps(p, upgradeImpact(doc, 'alpha', p.diff), doc);
    expect(ops).toEqual<Op[]>([
      { t: 'setPack', id: 'alpha', ref: NEW },
      { t: 'setProps', id: 'card1', patch: { title: null, tone: 'plain', size: null } },
      { t: 'setProps', id: 'card3', patch: { title: null } },
    ]);
  });

  it('is only the setPack when no node is affected', () => {
    const p = plan(BEFORE);
    expect(upgradeOps(p, [], upgradeDocument())).toEqual([{ t: 'setPack', id: 'alpha', ref: NEW }]);
  });

  it('deletes a removed option when the new default is not one of the new options', () => {
    const doc = upgradeDocument();
    const offList = packOf('1.1.0', [
      manifest('AlphaCard', {
        title: { type: 'text' },
        tone: { type: 'enum', options: ['plain'], default: 'missing' },
        size: { type: 'enum', options: ['s', 'm'] },
      }),
      manifest('AlphaBadge', {}),
    ]);
    const p = plan(offList);
    expect(upgradeOps(p, upgradeImpact(doc, 'alpha', p.diff), doc)).toEqual<Op[]>([
      { t: 'setPack', id: 'alpha', ref: NEW },
      { t: 'setProps', id: 'card1', patch: { tone: null } },
    ]);
  });

  it('deletes the value of a prop whose type changed', () => {
    const doc = upgradeDocument();
    const retyped = packOf('1.1.0', [
      manifest('AlphaCard', {
        title: { type: 'number' },
        tone: { type: 'enum', options: ['plain', 'loud'], default: 'plain' },
        size: { type: 'enum', options: ['s', 'm'] },
      }),
      manifest('AlphaBadge', {}),
    ]);
    const p = plan(retyped);
    expect(upgradeOps(p, upgradeImpact(doc, 'alpha', p.diff), doc)).toEqual<Op[]>([
      { t: 'setPack', id: 'alpha', ref: NEW },
      { t: 'setProps', id: 'card1', patch: { title: null } },
      { t: 'setProps', id: 'card3', patch: { title: null } },
    ]);
  });
});

/** upgradeDocument plus Hero exposing card3's title as heading and tone as mood; hero1 on Home overrides both. */
function exposingDocument(): CanvasDocument {
  const doc = upgradeDocument();
  doc.components.hero = {
    ...doc.components.hero!,
    props: [
      { name: 'heading', target: { node: 'card3', field: 'props.title' } },
      { name: 'mood', target: { node: 'card3', field: 'props.tone' } },
    ],
  };
  doc.nodes.hero1 = frame('hero1', {
    kind: 'instance',
    component: { source: 'local', id: 'hero' },
    props: { heading: '덮어씀', mood: 'loud' },
    layout: { mode: 'none' },
  });
  doc.nodes.root = { ...doc.nodes.root!, children: [...doc.nodes.root!.children, 'hero1'] };
  return doc;
}

describe('upgrading through exposed props and event handlers', () => {
  it("clears an instance's overrides and drops the exposed prop of a removed prop; one undo brings all back", async () => {
    const before = exposingDocument();
    const editor = createEditorStore({ doc: before });
    const p = plan();
    const impact = upgradeImpact(before, 'alpha', p.diff);
    expect(impactRows(before, impact, p.after).map((row) => [row.nodeId, row.place])).toEqual([
      ['card1', 'Home'],
      ['hero1', 'Home'],
      ['card3', '컴포넌트 Hero'],
    ]);
    expect(upgradeOps(p, impact, before).slice(2)).toEqual<Op[]>([
      { t: 'setProps', id: 'hero1', patch: { heading: null, mood: null } },
      { t: 'setProps', id: 'card3', patch: { title: null } },
      {
        t: 'setComponent',
        id: 'hero',
        patch: { props: [{ name: 'mood', target: { node: 'card3', field: 'props.tone' } }] },
      },
    ]);

    expect(await dispatchUpgrade(editor, p, 'up')).toEqual({ ok: true });
    const after = editor.getState().doc;
    expect(resolveInstance(after, 'hero1').nodes.card3?.props).toEqual({});
    expect(after.components.hero?.props.map((prop) => prop.name)).toEqual(['mood']);
    expect(editor.getState().undoStack).toHaveLength(1);

    expect(editor.getState().undo().ok).toBe(true);
    expect(editor.getState().doc).toEqual(before);
    expect(resolveInstance(editor.getState().doc, 'hero1').nodes.card3?.props).toEqual({
      title: '덮어씀',
      tone: 'loud',
    });
  });

  it('removes the handler of an event prop the new version does not have; one undo puts it back', async () => {
    const before = upgradeDocument();
    before.nodes.card2 = { ...before.nodes.card2!, events: { onPress: 'handlePress' } };
    const withEvent = packOf('1.0.0', [
      manifest('AlphaCard', {
        ...BEFORE.components[0]!.manifest.props,
        onPress: { type: 'event', signature: '() => void' },
      }),
      manifest('AlphaBadge', {}),
    ]);
    const p = planUpgrade({
      id: 'alpha',
      label: 'Alpha',
      ref: NEW,
      before: withEvent,
      after: AFTER,
    });
    const impact = upgradeImpact(before, 'alpha', p.diff);
    expect(
      impactRows(before, impact, p.after).find((row) => row.nodeId === 'card2')?.problems,
    ).toEqual(['이벤트 onPress이(가) 없어져 핸들러를 지웁니다']);
    expect(upgradeOps(p, impact, before)).toContainEqual<Op>({
      t: 'setEvent',
      id: 'card2',
      event: 'onPress',
      handler: null,
    });

    const editor = createEditorStore({ doc: before });
    expect(await dispatchUpgrade(editor, p, 'up')).toEqual({ ok: true });
    expect(editor.getState().doc.nodes.card2?.events).toBeUndefined();
    expect(editor.getState().undo().ok).toBe(true);
    expect(editor.getState().doc).toEqual(before);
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

  it('waits for an open transaction to end before it dispatches', async () => {
    const editor = createEditorStore({ doc: upgradeDocument() });
    expect(editor.getState().beginTransaction('drag').ok).toBe(true);
    const dispatch = vi.spyOn(editor.getState(), 'dispatch');
    const pending = dispatchUpgrade(editor, plan(), 'x');
    await Promise.resolve();
    await Promise.resolve();
    expect(dispatch).not.toHaveBeenCalled();
    expect(editor.getState().commitTransaction().ok).toBe(true);
    expect(await pending).toEqual({ ok: true });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(editor.getState().doc.packs).toEqual({ alpha: NEW });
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
    expect(problemText({ kind: 'prop-removed', prop: 't', exposed: 'h' }, 'X', AFTER)).toBe(
      '노출 prop h이(가) 가리키는 속성 t이(가) 없어져 덮어쓴 값을 지웁니다',
    );
    expect(
      problemText(
        { kind: 'enum-option-removed', prop: 'tone', value: 'loud', exposed: 'mood' },
        'X',
        AFTER,
      ),
    ).toBe('노출 prop mood의 선택지 loud이(가) 없어져 덮어쓴 값을 지웁니다');
    expect(
      problemText(
        { kind: 'exposed-prop-removed', prop: 't', componentId: 'c', exposed: 'h' },
        'X',
        AFTER,
      ),
    ).toBe('속성 t이(가) 없어져 노출 prop h을(를) 컴포넌트에서 뺍니다');
    expect(problemText({ kind: 'slot-removed', slot: 'children' }, 'X', AFTER)).toBe(
      '슬롯 children의 자식이 화면에서 빠집니다',
    );
  });

  it('gives no rows for an empty impact', () => {
    expect(impactRows(upgradeDocument(), [], AFTER)).toEqual([]);
  });
});
