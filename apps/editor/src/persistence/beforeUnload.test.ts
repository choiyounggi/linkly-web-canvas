import { describe, expect, it, vi } from 'vitest';
import { warnBeforeUnload } from './beforeUnload';

const fire = (target: EventTarget) => {
  const event = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
  target.dispatchEvent(event);
  return event;
};

describe('warnBeforeUnload', () => {
  it('asks to confirm leaving while an edit is unsaved', () => {
    const target = new EventTarget() as Window;
    warnBeforeUnload(target, { hasUnsavedChanges: () => true });
    expect(fire(target).defaultPrevented).toBe(true);
  });

  it('calls preventDefault itself, not only returnValue', () => {
    const target = new EventTarget() as Window;
    warnBeforeUnload(target, { hasUnsavedChanges: () => true });
    const event = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    const preventDefault = vi.spyOn(event, 'preventDefault');
    target.dispatchEvent(event);
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it('lets the page go when everything is saved', () => {
    const target = new EventTarget() as Window;
    warnBeforeUnload(target, { hasUnsavedChanges: () => false });
    expect(fire(target).defaultPrevented).toBe(false);
  });

  it('stops warning once removed', () => {
    const target = new EventTarget() as Window;
    const remove = warnBeforeUnload(target, { hasUnsavedChanges: () => true });
    remove();
    expect(fire(target).defaultPrevented).toBe(false);
  });

  it('passes on an error thrown while checking for unsaved edits', () => {
    const target = { addEventListener: () => {}, removeEventListener: () => {} };
    let listener: ((event: BeforeUnloadEvent) => void) | undefined;
    target.addEventListener = ((_: string, l: (event: BeforeUnloadEvent) => void) => {
      listener = l;
    }) as never;
    warnBeforeUnload(target, {
      hasUnsavedChanges: () => {
        throw new Error('broken');
      },
    });
    expect(() => listener?.(new Event('beforeunload') as BeforeUnloadEvent)).toThrow('broken');
  });
});
