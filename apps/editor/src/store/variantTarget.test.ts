import { planRenameVariant, validateDocument } from '@linkly/ir';
import { describe, expect, it } from 'vitest';
import { variantDocument } from '../canvas/componentTestDocument';
import { createEditorStore, keptVariantTarget, PAGE_SURFACE } from './editorStore';

const ROW = { kind: 'component', id: 'cmp_row' } as const;

const setup = () => {
  const store = createEditorStore({ doc: variantDocument() });
  const state = () => store.getState();
  expect(state().setSurface(ROW)).toBe(true);
  return { store, state };
};

describe('variantTarget', () => {
  it('uses a fixture the IR accepts', () => {
    expect(validateDocument(variantDocument())).toEqual([]);
  });

  it('chooses options in order, the last chosen axis taking style edits', () => {
    const { state } = setup();
    expect(state().variantTarget).toBeNull();
    expect(state().setVariantTarget('size', 'lg')).toBe(true);
    expect(state().variantTarget).toEqual({ size: 'lg' });
    expect(state().variantWriteAxis).toBe('size');
    expect(state().setVariantTarget('tone', 'dark')).toBe(true);
    expect(state().variantWriteAxis).toBe('tone');
    expect(state().setVariantWriteAxis('size')).toBe(true);
    expect(state().variantWriteAxis).toBe('size');
    // Leaving the write axis to every variant moves writing to the other one.
    expect(state().setVariantTarget('size', null)).toBe(true);
    expect(state().variantTarget).toEqual({ tone: 'dark' });
    expect(state().variantWriteAxis).toBe('tone');
    expect(state().setVariantTarget('tone', null)).toBe(true);
    expect(state().variantTarget).toBeNull();
    expect(state().variantWriteAxis).toBeNull();
    expect(state().undoStack).toEqual([]);
  });

  it('refuses a page, an unknown axis or option, another breakpoint and a write axis not chosen', () => {
    const store = createEditorStore({ doc: variantDocument() });
    expect(store.getState().setVariantTarget('size', 'lg')).toBe(false);
    const { state } = setup();
    expect(state().setVariantTarget('shape', 'round')).toBe(false);
    expect(state().setVariantTarget('size', 'xl')).toBe(false);
    expect(state().setVariantWriteAxis('size')).toBe(false);
    state().setBreakpoint('tablet');
    expect(state().setVariantTarget('size', 'lg')).toBe(false);
    expect(state().variantTarget).toBeNull();
  });

  it('never stands together with a state: choosing clears it, and a state is refused', () => {
    const { state } = setup();
    expect(state().setInteractionState('hover')).toBe(true);
    state().setVariantTarget('size', 'sm');
    expect(state().interactionState).toBeNull();
    expect(state().setInteractionState('hover')).toBe(false);
    expect(state().interactionState).toBeNull();
    state().setVariantTarget('size', null);
    expect(state().setInteractionState('hover')).toBe(true);
  });

  it('clears when the surface changes or the breakpoint leaves desktop', () => {
    const { state } = setup();
    state().setVariantTarget('size', 'lg');
    expect(state().setSurface(PAGE_SURFACE)).toBe(true);
    expect([state().variantTarget, state().variantWriteAxis]).toEqual([null, null]);
    state().setSurface(ROW);
    state().setVariantTarget('size', 'lg');
    state().setBreakpoint('mobile');
    expect(state().variantTarget).toBeNull();
  });

  it('drops an axis that is removed, and brings nothing back on undo', () => {
    const { state } = setup();
    state().setVariantTarget('size', 'lg');
    state().setVariantTarget('tone', 'dark');
    const variants = state().doc.components['cmp_row']!.variants!;
    expect(
      state().dispatch({
        t: 'setComponent',
        id: 'cmp_row',
        patch: { variants: variants.filter((axis) => axis.name !== 'tone') },
      }),
    ).toEqual({ ok: true });
    expect(state().variantTarget).toEqual({ size: 'lg' });
    expect(state().variantWriteAxis).toBe('size');
    state().undo();
    expect(state().variantTarget).toEqual({ size: 'lg' });
  });

  it('moves writing to the axis chosen most recently of those left when the write axis is removed', () => {
    const { state } = setup();
    const variants = state().doc.components['cmp_row']!.variants!;
    expect(
      state().dispatch({
        t: 'setComponent',
        id: 'cmp_row',
        patch: { variants: [...variants, { name: 'shape', options: ['a', 'b'], default: 'a' }] },
      }),
    ).toEqual({ ok: true });
    state().setVariantTarget('size', 'lg');
    state().setVariantTarget('tone', 'dark');
    state().setVariantTarget('shape', 'b');
    expect(state().variantWriteAxis).toBe('shape');
    state().dispatch({ t: 'setComponent', id: 'cmp_row', patch: { variants } });
    expect(state().variantTarget).toEqual({ size: 'lg', tone: 'dark' });
    expect(state().variantWriteAxis).toBe('tone');
  });

  it('drops an option renamed away, and keeps an untouched choice object as is', () => {
    const { state } = setup();
    state().setVariantTarget('size', 'lg');
    const before = state().variantTarget;
    state().dispatch({ t: 'setText', id: 'name', text: 'Zed' });
    expect(state().variantTarget).toBe(before);
    state().dispatch(
      planRenameVariant(state().doc, 'cmp_row', { axis: 'size', option: 'lg', to: 'large' }),
    );
    expect(state().variantTarget).toBeNull();
    expect(state().variantWriteAxis).toBeNull();
  });

  it('keptVariantTarget: null in, null out; a page or a missing component leaves nothing', () => {
    const doc = variantDocument();
    expect(keptVariantTarget(doc, ROW, null, null)).toEqual({
      variantTarget: null,
      variantWriteAxis: null,
    });
    expect(keptVariantTarget(doc, PAGE_SURFACE, { size: 'lg' }, 'size').variantTarget).toBeNull();
    expect(
      keptVariantTarget(doc, { kind: 'component', id: 'gone' }, { size: 'lg' }, 'size')
        .variantTarget,
    ).toBeNull();
    expect(keptVariantTarget(doc, ROW, {}, null).variantTarget).toBeNull();
  });
});
