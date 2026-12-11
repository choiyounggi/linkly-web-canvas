import type { CanvasDocument } from '@linkly/ir';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { canvasStore, initialCanvasState } from '../canvas/canvasStore';
import { componentDocument, variantDocument } from '../canvas/componentTestDocument';
import { selectionStore } from '../selection/selectionStore';
import { EditingAllowedContext } from '../shell/editingAllowed';
import { createEditorStore, EditorStoreProvider } from '../store';
import { InspectorPanel, VARIANT_BLOCKS_STATES } from './InspectorPanel';
import { variantEditStyle } from './StyleSection';

function setup(doc: CanvasDocument = variantDocument(), selected = 'row') {
  const store = createEditorStore({ doc });
  expect(store.getState().setSurface({ kind: 'component', id: 'cmp_row' })).toBe(true);
  act(() => selectionStore.getState().select([selected]));
  render(
    <EditorStoreProvider store={store}>
      <EditingAllowedContext value={true}>
        <InspectorPanel />
      </EditingAllowedContext>
    </EditorStoreProvider>,
  );
  return { store, state: () => store.getState(), user: userEvent.setup() };
}

afterEach(() => {
  act(() => {
    selectionStore.getState().clear();
    canvasStore.setState(initialCanvasState());
  });
});

const bar = () => screen.getByTestId('variant-target');
const select = (axis: string) => within(bar()).getByLabelText<HTMLSelectElement>(axis);
const field = (key: string) =>
  document.querySelector<HTMLElement>(
    `[data-testid="inspector-field"][data-field="style.${key}"]`,
  )!;
const valueOf = (key: string) => field(key).querySelector('input')!.value;
const noteOf = (key: string) => within(field(key)).queryByTestId('override-note')?.textContent;
const setValue = async (user: ReturnType<typeof userEvent.setup>, key: string, value: string) => {
  const input = field(key).querySelector('input')!;
  await user.clear(input);
  await user.type(input, `${value}{Enter}`);
};
const tab = (name: string) =>
  screen
    .getByRole('tablist', { name: '스타일 상태' })
    .querySelector<HTMLElement>(`[role="tab"][data-state="${name}"]`)!;

describe('variant edit target', () => {
  it('shows no 변형 row for a component without axes', () => {
    setup(componentDocument());
    expect(screen.queryByTestId('variant-target')).toBeNull();
  });

  it('reads and writes the chosen option layer, marked 덮어씀, and resets it', async () => {
    const { state, user } = setup();
    expect(valueOf('background')).toBe('#ffffff');
    await user.selectOptions(select('size'), 'lg');
    expect(state().variantTarget).toEqual({ size: 'lg' });
    expect(valueOf('background')).toBe('#00ff00');
    expect(noteOf('background')).toBe('덮어씀');
    expect(noteOf('color')).toBeUndefined();

    await setValue(user, 'background', '#123456');
    const row = state().doc.nodes['row']!;
    expect(row.variantStyles!['size']).toEqual({ lg: { background: '#123456' } });
    expect(row.style['background']).toBe('#ffffff');

    await user.click(
      within(field('background')).getByRole('button', { name: '배경색 기본값으로' }),
    );
    expect(state().doc.nodes['row']!.variantStyles!['size']).toBeUndefined();
    expect(valueOf('background')).toBe('#ffffff');
  });

  it('shows options over the base in axis order and writes to the axis chosen last, or the radio’s', async () => {
    const { state, user } = setup();
    await user.selectOptions(select('tone'), 'dark');
    await user.selectOptions(select('size'), 'lg');
    // tone comes after size in the component: its background wins.
    expect(valueOf('background')).toBe('#000000');
    expect(valueOf('color')).toBe('#eeeeee');
    await setValue(user, 'color', '#abcdef');
    expect(state().doc.nodes['row']!.variantStyles!['size']!['lg']).toEqual({
      background: '#00ff00',
      color: '#abcdef',
    });
    const radios = screen.getByTestId('variant-write-axis');
    await user.click(within(radios).getByLabelText('tone'));
    expect(state().variantWriteAxis).toBe('tone');
    await setValue(user, 'paddingTop', '6');
    expect(state().doc.nodes['row']!.variantStyles!['tone']!['dark']!['paddingTop']).toBe(6);
  });

  it('writes the base again with 모든 변형(기본)', async () => {
    const { state, user } = setup();
    await user.selectOptions(select('size'), 'lg');
    await user.selectOptions(select('size'), '');
    expect(state().variantTarget).toBeNull();
    await setValue(user, 'background', '#222222');
    expect(state().doc.nodes['row']!.style['background']).toBe('#222222');
    expect(state().doc.nodes['row']!.variantStyles!['size']).toEqual({
      lg: { background: '#00ff00' },
    });
  });

  it('blocks the state tabs while a variant is targeted, and frees them after', async () => {
    const { state, user } = setup();
    await user.click(tab('hover'));
    expect(state().interactionState).toBe('hover');
    await user.selectOptions(select('size'), 'sm');
    expect(state().interactionState).toBeNull();
    expect(tab('hover').getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByTestId('state-tabs-blocked').textContent).toBe(VARIANT_BLOCKS_STATES);
    await user.click(tab('hover'));
    expect(state().interactionState).toBeNull();
    await user.selectOptions(select('size'), '');
    expect(tab('hover').getAttribute('aria-disabled')).toBeNull();
  });

  it('disables the selects off desktop and says why', () => {
    const { store } = setup();
    act(() => store.getState().setBreakpoint('tablet'));
    expect(select('size').disabled).toBe(true);
    expect(within(bar()).getByText('변형 스타일은 Desktop에서 고칩니다')).toBeTruthy();
  });

  it('shows what the canvas draws: an axis not chosen in its default option, with the note naming it', async () => {
    const doc = variantDocument();
    doc.components['cmp_row'] = {
      ...doc.components['cmp_row']!,
      variants: [
        { name: 'size', options: ['sm', 'md', 'lg'], default: 'md' },
        { name: 'tone', options: ['light', 'dark'], default: 'dark' },
      ],
    };
    const { state, user } = setup(doc);
    await user.selectOptions(select('size'), 'lg');
    expect(state().variantTarget).toEqual({ size: 'lg' });
    // size.lg's #00ff00 is the layer edited, but tone's default dark draws over it.
    expect(valueOf('background')).toBe('#000000');
    expect(valueOf('color')).toBe('#eeeeee');
    expect(noteOf('background')).toBe('덮어씀');
    const shadow = (key: string) => within(field(key)).queryByTestId('field-note')?.textContent;
    expect(shadow('background')).toBe('다른 변형(tone=dark)이 이 값을 덮습니다');
    expect(shadow('color')).toBe('다른 변형(tone=dark)이 이 값을 덮습니다');
    expect(shadow('paddingTop')).toBeUndefined();
    // Choosing tone light: nothing covers size.lg any more.
    await user.selectOptions(select('tone'), 'light');
    await user.click(within(screen.getByTestId('variant-write-axis')).getByLabelText('size'));
    expect(valueOf('background')).toBe('#00ff00');
    expect(shadow('background')).toBeUndefined();
  });

  it('variantEditStyle: every axis in order, a missing, inherited or unknown choice drawn as the default', () => {
    const node = variantDocument().nodes['row']!;
    const variants = [
      { name: 'size', options: ['sm', 'md', 'lg'], default: 'md' },
      { name: 'tone', options: ['light', 'dark'], default: 'dark' },
    ];
    const edit = (choice: Record<string, string>) =>
      variantEditStyle(node, { variants, choice, axis: 'size' });
    expect(edit({ size: 'lg' })).toEqual({ background: '#000000', color: '#eeeeee' });
    expect(edit({ size: 'lg', tone: 'light' })).toEqual({
      background: '#00ff00',
      color: '#111111',
    });
    expect(edit({ size: 'xl', tone: 'toString' })).toEqual({
      background: '#000000',
      color: '#eeeeee',
    });
    expect(edit(Object.create({ tone: 'light' }) as Record<string, string>)).toEqual({
      background: '#000000',
      color: '#eeeeee',
    });
  });

  it('drops the refusal sentence when the variant being edited changes', async () => {
    const doc = variantDocument();
    const letters = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    doc.components['cmp_row'] = {
      ...doc.components['cmp_row']!,
      variants: [
        { name: 'one', options: letters, default: 'a' },
        { name: 'two', options: letters, default: 'a' },
        { name: 'three', options: ['x', 'y'], default: 'x' },
      ],
    };
    doc.nodes['row'] = {
      ...doc.nodes['row']!,
      variantStyles: { one: { a: { opacity: 0.5 } }, two: { b: { opacity: 0.4 } } },
    };
    doc.nodes['inst2'] = { ...doc.nodes['inst2']!, props: { title: 'Bob' } };
    const { user } = setup(doc);
    await user.selectOptions(select('three'), 'y');
    await setValue(user, 'background', '#123456');
    expect(screen.queryByTestId('style-error')).not.toBeNull();
    await user.selectOptions(select('one'), 'b');
    expect(screen.queryByTestId('style-error')).toBeNull();
  });

  it('shows the sentence above the style section when a write passes 64 combinations', async () => {
    const doc = variantDocument();
    const letters = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    doc.components['cmp_row'] = {
      ...doc.components['cmp_row']!,
      variants: [
        { name: 'one', options: letters, default: 'a' },
        { name: 'two', options: letters, default: 'a' },
        { name: 'three', options: ['x', 'y'], default: 'x' },
      ],
    };
    doc.nodes['row'] = {
      ...doc.nodes['row']!,
      variantStyles: { one: { a: { opacity: 0.5 } }, two: { b: { opacity: 0.4 } } },
    };
    doc.nodes['inst2'] = { ...doc.nodes['inst2']!, props: { title: 'Bob' } };
    const { state, user } = setup(doc);
    const before = state().doc;
    await user.selectOptions(select('three'), 'y');
    await setValue(user, 'background', '#123456');
    expect(screen.getByTestId('style-error').textContent).toMatch(
      /^한 요소에 스타일을 준 축들의 옵션 조합이 64개를 넘습니다/,
    );
    expect(screen.getByTestId('style-error').getAttribute('role')).toBe('alert');
    expect(state().doc).toBe(before);
  });
});
