import { act, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createEditorStore, selectCanUndo } from './editorStore';
import { EditorStoreProvider, useEditorStore, useEditorStoreApi } from './EditorStoreProvider';
import { smallDocument } from './testDocument';

function LabelText() {
  const value = useEditorStore((state) => state.doc.nodes.label?.text ?? '');
  const canUndo = useEditorStore(selectCanUndo);
  return (
    <p data-testid="label">
      {value}
      {canUndo ? ' (undoable)' : ''}
    </p>
  );
}

describe('EditorStoreProvider and useEditorStore', () => {
  it('re-renders a selector when a dispatch changes what it selects', () => {
    const store = createEditorStore({ doc: smallDocument() });
    render(
      <EditorStoreProvider store={store}>
        <LabelText />
      </EditorStoreProvider>,
    );
    expect(screen.getByTestId('label').textContent).toBe('Hello');

    act(() => {
      store.getState().dispatch({ t: 'setText', id: 'label', text: 'Bye' });
    });
    expect(screen.getByTestId('label').textContent).toBe('Bye (undoable)');

    act(() => {
      store.getState().undo();
    });
    expect(screen.getByTestId('label').textContent).toBe('Hello');
  });

  it('gives each provider without a store its own store', () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <EditorStoreProvider>{children}</EditorStoreProvider>
    );
    const first = renderHook(() => useEditorStoreApi(), { wrapper });
    const second = renderHook(() => useEditorStoreApi(), { wrapper });
    act(() => first.result.current.getState().setBreakpoint('tablet'));

    expect(first.result.current).not.toBe(second.result.current);
    expect(first.result.current.getState().breakpoint).toBe('tablet');
    expect(second.result.current.getState().breakpoint).toBe('desktop');
  });

  it('keeps the same store across re-renders', () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <EditorStoreProvider>{children}</EditorStoreProvider>
    );
    const { result, rerender } = renderHook(() => useEditorStoreApi(), { wrapper });
    const before = result.current;
    rerender();
    expect(result.current).toBe(before);
  });

  it('throws a clear error when used outside a provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useEditorStore((state) => state.breakpoint))).toThrow(
      'useEditorStore must be used inside <EditorStoreProvider>.',
    );
  });
});
