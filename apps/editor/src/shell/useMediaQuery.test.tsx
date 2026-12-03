import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { stubViewportWidth } from '../test/matchMedia';
import { useMediaQuery } from './useMediaQuery';

const QUERY = '(min-width: 500px)';

describe('useMediaQuery', () => {
  it.each([
    [499, false],
    [500, true],
    [501, true],
  ])('at width %i returns %s for (min-width: 500px)', (width, expected) => {
    stubViewportWidth(width);
    const { result } = renderHook(() => useMediaQuery(QUERY));
    expect(result.current).toBe(expected);
  });

  it('updates when the viewport crosses the width', () => {
    const viewport = stubViewportWidth(800);
    const { result } = renderHook(() => useMediaQuery(QUERY));

    act(() => viewport.setWidth(499));
    expect(result.current).toBe(false);

    act(() => viewport.setWidth(500));
    expect(result.current).toBe(true);
  });

  it('removes the same change listener it added when unmounted', () => {
    const viewport = stubViewportWidth(800);
    const { unmount } = renderHook(() => useMediaQuery(QUERY));
    expect(viewport.addEventListener).toHaveBeenCalledTimes(1);
    const [type, listener] = viewport.addEventListener.mock.calls[0] ?? [];
    expect(type).toBe('change');
    expect(viewport.removeEventListener).not.toHaveBeenCalled();

    unmount();

    expect(viewport.removeEventListener).toHaveBeenCalledTimes(1);
    expect(viewport.removeEventListener).toHaveBeenCalledWith('change', listener);
  });

  it('returns true when matchMedia is unavailable', () => {
    vi.stubGlobal('matchMedia', undefined);
    const { result } = renderHook(() => useMediaQuery(QUERY));
    expect(result.current).toBe(true);
  });

  it('fails loudly when the stub is given a query it cannot evaluate', () => {
    stubViewportWidth(800);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useMediaQuery('(max-width: 500px)'))).toThrow(
      'unsupported media query "(max-width: 500px)"',
    );
  });
});
