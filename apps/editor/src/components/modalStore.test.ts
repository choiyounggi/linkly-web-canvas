import { afterEach, describe, expect, it } from 'vitest';
import { createExtractDialogStore } from './componentActions';
import { isModalOpen, modalStore, openModal } from './modalStore';

afterEach(() => {
  modalStore.setState({ open: 0 });
});

describe('modalStore', () => {
  it('counts open modals until each one closes', () => {
    expect(isModalOpen()).toBe(false);
    const first = openModal();
    const second = openModal();
    expect(modalStore.getState().open).toBe(2);
    first();
    expect(isModalOpen()).toBe(true);
    second();
    expect(isModalOpen()).toBe(false);
  });

  it('closes a modal once, however often its close is called', () => {
    const close = openModal();
    const other = openModal();
    close();
    close();
    expect(modalStore.getState().open).toBe(1);
    other();
    expect(modalStore.getState().open).toBe(0);
  });

  it('counts a 컴포넌트로 만들기 request as open from open() to close(), even unrendered', () => {
    const store = createExtractDialogStore();
    store.getState().close();
    expect(isModalOpen()).toBe(false);
    store.getState().open(['a']);
    // A second open while one is pending is ignored and counts nothing.
    store.getState().open(['b']);
    expect(modalStore.getState().open).toBe(1);
    store.getState().close();
    store.getState().close();
    expect(modalStore.getState().open).toBe(0);
  });
});
