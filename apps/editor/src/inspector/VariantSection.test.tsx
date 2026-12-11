import type { CanvasDocument } from '@linkly/ir';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { canvasStore, initialCanvasState } from '../canvas/canvasStore';
import { componentDocument, localInstance, variantDocument } from '../canvas/componentTestDocument';
import { selectionStore } from '../selection/selectionStore';
import { EditingAllowedContext } from '../shell/editingAllowed';
import { createEditorStore, EditorStoreProvider } from '../store';
import { InspectorPanel } from './InspectorPanel';

function setup(doc: CanvasDocument = variantDocument()) {
  const store = createEditorStore({ doc });
  expect(store.getState().setSurface({ kind: 'component', id: 'cmp_row' })).toBe(true);
  render(
    <EditorStoreProvider store={store}>
      <EditingAllowedContext value={true}>
        <InspectorPanel />
      </EditingAllowedContext>
    </EditorStoreProvider>,
  );
  const state = () => store.getState();
  return { store, state, user: userEvent.setup() };
}

afterEach(() => {
  act(() => {
    selectionStore.getState().clear();
    canvasStore.setState(initialCanvasState());
  });
});

const section = () => screen.getByTestId('variant-section');
const axisRow = (name: string) =>
  within(section())
    .getAllByTestId('variant-axis')
    .find((row) => row.dataset['axis'] === name) as HTMLElement;
const axesOf = (doc: CanvasDocument) =>
  (doc.components['cmp_row']!.variants ?? []).map((axis) => [
    axis.name,
    axis.options,
    axis.default,
  ]);
const dialog = () => screen.queryByTestId('variant-remove-dialog');

describe('variant section', () => {
  it('says there are no variants for a component without axes', () => {
    setup(componentDocument());
    expect(within(section()).getByTestId('variant-empty').textContent).toBe('변형이 없습니다');
  });

  it('adds an axis whose default is its first option, and clears the fields', async () => {
    const { state, user } = setup();
    const add = within(section()).getByRole('group', { name: '축 추가' });
    await user.type(within(add).getByLabelText('새 축 이름'), 'shape');
    await user.type(within(add).getByLabelText('옵션 1'), 'round');
    await user.type(within(add).getByLabelText('옵션 2'), 'square');
    await user.click(within(add).getByRole('button', { name: '축 추가' }));
    expect(axesOf(state().doc).at(-1)).toEqual(['shape', ['round', 'square'], 'round']);
    expect(within(add).getByLabelText<HTMLInputElement>('새 축 이름').value).toBe('');
    expect(state().undoStack).toHaveLength(1);
  });

  it('refuses a taken axis name under the add row, keeping what was typed', async () => {
    const { state, user } = setup();
    const before = state().doc;
    const add = within(section()).getByRole('group', { name: '축 추가' });
    await user.type(within(add).getByLabelText('새 축 이름'), 'title');
    await user.type(within(add).getByLabelText('옵션 1'), 'a');
    await user.type(within(add).getByLabelText('옵션 2'), 'b{Enter}');
    expect(within(add).getByRole('alert').textContent).toBe(
      '다른 축이나 밖에서 바꿀 수 있는 값과 이름이 겹칩니다',
    );
    expect(within(add).getByLabelText<HTMLInputElement>('새 축 이름').value).toBe('title');
    expect(state().doc).toBe(before);
  });

  it('disables 축 추가 at three axes and says why', async () => {
    const { user } = setup();
    const add = within(section()).getByRole('group', { name: '축 추가' });
    await user.type(within(add).getByLabelText('새 축 이름'), 'shape');
    await user.type(within(add).getByLabelText('옵션 1'), 'a');
    await user.type(within(add).getByLabelText('옵션 2'), 'b{Enter}');
    const button = within(add).getByRole<HTMLButtonElement>('button', { name: '축 추가' });
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('title')).toBe('축은 3개까지입니다');
  });

  it('renames an axis in one op that keeps instance values and node styles; one undo restores', async () => {
    const { state, user } = setup();
    const before = state().doc;
    const input = within(axisRow('size')).getByLabelText<HTMLInputElement>('축 이름');
    await user.clear(input);
    await user.type(input, 'scale{Enter}');
    expect(state().undoStack).toHaveLength(1);
    expect(state().undoStack[0]!.ops).toHaveLength(1);
    expect(state().doc.nodes['inst2']!.props).toEqual({ title: 'Bob', scale: 'lg' });
    expect(state().doc.nodes['row']!.variantStyles!['scale']).toEqual({
      lg: { background: '#00ff00' },
    });
    act(() => {
      state().undo();
    });
    expect(state().doc).toEqual(before);
  });

  it('renames an option the same way, the instance value following it', async () => {
    const { state, user } = setup();
    const before = state().doc;
    const input = within(axisRow('size')).getByLabelText<HTMLInputElement>('size 옵션 lg 이름');
    await user.clear(input);
    await user.type(input, 'large{Enter}');
    expect(state().undoStack.map((entry) => entry.ops.length)).toEqual([1]);
    expect(state().doc.nodes['inst2']!.props['size']).toBe('large');
    expect(state().doc.nodes['row']!.variantStyles!['size']).toEqual({
      large: { background: '#00ff00' },
    });
    act(() => {
      state().undo();
    });
    expect(state().doc).toEqual(before);
  });

  it('refuses an option name that breaks the rule, under that option, keeping the text', async () => {
    const { state, user } = setup();
    const input = within(axisRow('size')).getByLabelText<HTMLInputElement>('size 옵션 lg 이름');
    await user.clear(input);
    await user.type(input, '9lives{Enter}');
    const option = input.closest('[data-testid="variant-option"]') as HTMLElement;
    expect(within(option).getByRole('alert').textContent).toMatch(/^이름은 영문자로 시작하고/);
    expect(input.value).toBe('9lives');
    expect(state().undoStack).toEqual([]);
  });

  it('adds an option, and removes an unused one at once', async () => {
    const { state, user } = setup();
    await user.type(within(axisRow('tone')).getByLabelText('tone 새 옵션 이름'), 'muted{Enter}');
    expect(axesOf(state().doc)[1]).toEqual(['tone', ['light', 'dark', 'muted'], 'light']);
    await user.click(within(axisRow('size')).getByRole('button', { name: 'size 옵션 sm 빼기' }));
    expect(dialog()).toBeNull();
    expect(axesOf(state().doc)[0]).toEqual(['size', ['md', 'lg'], 'md']);
  });

  it('disables 빼기 on an axis with two options', () => {
    setup();
    const button = within(axisRow('tone')).getByRole<HTMLButtonElement>('button', {
      name: 'tone 옵션 dark 빼기',
    });
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('title')).toBe('옵션은 2개 이상이어야 합니다');
  });

  it('changes the default with the select', async () => {
    const { state, user } = setup();
    await user.selectOptions(within(axisRow('size')).getByLabelText('기본값'), 'lg');
    expect(axesOf(state().doc)[0]).toEqual(['size', ['sm', 'md', 'lg'], 'lg']);
  });

  it('removes an axis with nothing to erase at once', async () => {
    const { store, state, user } = setup();
    const doc = state().doc;
    act(() => {
      store.getState().dispatch({
        t: 'setComponent',
        id: 'cmp_row',
        patch: {
          variants: [
            ...doc.components['cmp_row']!.variants!,
            { name: 'shape', options: ['a', 'b'], default: 'a' },
          ],
        },
      });
    });
    await user.click(within(axisRow('shape')).getByRole('button', { name: 'shape 축 빼기' }));
    expect(dialog()).toBeNull();
    expect(axesOf(state().doc).map(([name]) => name)).toEqual(['size', 'tone']);
  });

  it('asks before removing an axis with styles and values; 취소 keeps it, 빼기 removes it, one undo restores', async () => {
    const { state, user } = setup();
    const before = state().doc;
    await user.click(within(axisRow('size')).getByRole('button', { name: 'size 축 빼기' }));
    const box = dialog() as HTMLElement;
    expect(
      within(box).getByText('변형 스타일 1개와 인스턴스 1곳의 선택이 지워집니다'),
    ).toBeTruthy();
    const rows = within(box).getAllByTestId('variant-remove-override');
    expect(rows.map((row) => row.textContent)).toEqual(['HomeUserRowlg']);
    await user.click(within(box).getByRole('button', { name: '취소' }));
    expect(dialog()).toBeNull();
    expect(state().doc).toBe(before);

    await user.click(within(axisRow('size')).getByRole('button', { name: 'size 축 빼기' }));
    await user.click(within(dialog()!).getByRole('button', { name: '빼기' }));
    expect(dialog()).toBeNull();
    expect(axesOf(state().doc).map(([name]) => name)).toEqual(['tone']);
    expect(state().doc.nodes['inst2']!.props).toEqual({ title: 'Bob' });
    expect(state().undoStack).toHaveLength(1);
    act(() => {
      state().undo();
    });
    expect(state().doc).toEqual(before);
  });

  it('asks before removing an option with a style but no instance, listing none', async () => {
    const { state, user } = setup();
    await user.type(within(axisRow('tone')).getByLabelText('tone 새 옵션 이름'), 'muted{Enter}');
    await user.click(within(axisRow('tone')).getByRole('button', { name: 'tone 옵션 dark 빼기' }));
    const box = dialog() as HTMLElement;
    expect(
      within(box).getByText('변형 스타일 1개와 인스턴스 0곳의 선택이 지워집니다'),
    ).toBeTruthy();
    expect(within(box).queryAllByTestId('variant-remove-override')).toEqual([]);
    await user.click(within(box).getByRole('button', { name: '빼기' }));
    expect(axesOf(state().doc)[1]).toEqual(['tone', ['light', 'muted'], 'light']);
    expect(state().doc.nodes['row']!.variantStyles!['tone']).toBeUndefined();
  });

  it('asks before removing the default option, saying what becomes the default and how many instances follow it', async () => {
    const { state, user } = setup();
    await user.click(within(axisRow('size')).getByRole('button', { name: 'size 옵션 md 빼기' }));
    const box = dialog() as HTMLElement;
    // inst1 chooses no size (it draws md); inst2 chooses lg.
    expect(within(box).getByTestId('variant-remove-detail').textContent).toBe(
      '기본값이 sm(으)로 바뀌어, 값을 고르지 않은 인스턴스 1곳의 모습이 바뀔 수 있습니다',
    );
    expect(state().doc.components['cmp_row']!.variants![0]!.default).toBe('md');
    await user.click(within(box).getByRole('button', { name: '빼기' }));
    expect(axesOf(state().doc)[0]).toEqual(['size', ['sm', 'lg'], 'sm']);
  });

  it('puts the focus on the section title once a confirmed removal took its button away', async () => {
    const { state, user } = setup();
    await user.click(within(axisRow('size')).getByRole('button', { name: 'size 축 빼기' }));
    await user.click(within(dialog()!).getByRole('button', { name: '빼기' }));
    expect(axesOf(state().doc).map(([name]) => name)).toEqual(['tone']);
    const title = document.getElementById(section().getAttribute('aria-labelledby')!)!;
    expect(title.textContent).toBe('변형');
    expect(document.activeElement).toBe(title);
  });

  it('keeps what is typed in the last axis when the middle one is removed', async () => {
    const { store, state, user } = setup();
    const doc = state().doc;
    act(() => {
      store.getState().dispatch({
        t: 'setComponent',
        id: 'cmp_row',
        patch: {
          variants: [
            ...doc.components['cmp_row']!.variants!,
            { name: 'shape', options: ['a', 'b'], default: 'a' },
          ],
        },
      });
    });
    await user.type(within(axisRow('shape')).getByLabelText('shape 새 옵션 이름'), 'round');
    await user.click(within(axisRow('tone')).getByRole('button', { name: 'tone 축 빼기' }));
    await user.click(within(dialog()!).getByRole('button', { name: '빼기' }));
    expect(axesOf(state().doc).map(([name]) => name)).toEqual(['size', 'shape']);
    expect(
      within(axisRow('shape')).getByLabelText<HTMLInputElement>('shape 새 옵션 이름').value,
    ).toBe('round');
    expect(
      within(axisRow('size')).getByLabelText<HTMLInputElement>('size 새 옵션 이름').value,
    ).toBe('');
  });

  it('keeps the focus, and what is typed, in a field renamed with Enter', async () => {
    const { user } = setup();
    const input = within(axisRow('size')).getByLabelText<HTMLInputElement>('축 이름');
    await user.clear(input);
    await user.type(input, 'sca');
    // Not confirmed yet: the row is still size's, with the draft in it.
    expect(within(axisRow('size')).getByLabelText<HTMLInputElement>('축 이름').value).toBe('sca');
    await user.type(input, 'le{Enter}');
    const renamed = within(axisRow('scale')).getByLabelText<HTMLInputElement>('축 이름');
    expect(renamed.value).toBe('scale');
    expect(document.activeElement).toBe(renamed);

    const option = within(axisRow('scale')).getByLabelText<HTMLInputElement>('scale 옵션 lg 이름');
    await user.clear(option);
    await user.type(option, 'large{Enter}');
    expect(document.activeElement).toBe(
      within(axisRow('scale')).getByLabelText('scale 옵션 large 이름'),
    );
  });

  it('lists 20 instances and "외 1곳" for 21', async () => {
    const doc = variantDocument();
    const ids = Array.from({ length: 21 }, (_, i) => `many${i}`);
    for (const id of ids) doc.nodes[id] = localInstance(id, { props: { size: 'sm' } });
    doc.nodes['root'] = {
      ...doc.nodes['root']!,
      children: [...doc.nodes['root']!.children, ...ids],
    };
    const { user } = setup(doc);
    await user.click(within(axisRow('size')).getByRole('button', { name: 'size 옵션 sm 빼기' }));
    const box = dialog() as HTMLElement;
    expect(within(box).getAllByTestId('variant-remove-override')).toHaveLength(20);
    expect(within(box).getByTestId('variant-remove-more').textContent).toBe('외 1곳');
  });
});
