import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createCanvasStore } from '../canvas/canvasStore';
import { fetchFailureReason, PACK_FAILURE_REASON } from '../canvas/packFiles';
import { PackAlerts } from './PackAlerts';

afterEach(cleanup);

describe('PackAlerts', () => {
  it('shows one alert per failed pack, with its reason', () => {
    const canvasStore = createCanvasStore();
    canvasStore.setState({
      packs: {
        alpha: { state: 'loaded' },
        beta: { state: 'failed', message: PACK_FAILURE_REASON.HASH_MISMATCH },
        gamma: { state: 'failed', message: fetchFailureReason(404) },
        delta: { state: 'loading' },
      },
    });
    render(<PackAlerts canvasStore={canvasStore} />);
    expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toEqual([
      '팩 beta을(를) 불러오지 못했습니다: 파일이 고정된 해시와 다릅니다',
      '팩 gamma을(를) 불러오지 못했습니다: 팩 파일을 가져오지 못했습니다(404)',
    ]);
  });

  it('shows each runtime reason as its sentence', () => {
    const canvasStore = createCanvasStore();
    canvasStore.setState({
      packs: Object.fromEntries(
        Object.entries(PACK_FAILURE_REASON).map(([code, message]) => [
          code.toLowerCase(),
          { state: 'failed' as const, message },
        ]),
      ),
    });
    render(<PackAlerts canvasStore={canvasStore} />);
    const texts = screen.getAllByRole('alert').map((alert) => alert.textContent);
    expect(texts).toEqual([
      '팩 hash_mismatch을(를) 불러오지 못했습니다: 파일이 고정된 해시와 다릅니다',
      '팩 import_failed을(를) 불러오지 못했습니다: 코드를 실행하지 못했습니다',
      '팩 invalid_pack을(를) 불러오지 못했습니다: 팩 설명이 올바르지 않습니다',
      '팩 missing_export을(를) 불러오지 못했습니다: 필요한 내보내기가 없습니다',
    ]);
  });

  it('shows nothing without packs, or when every pack loaded or is loading', () => {
    const canvasStore = createCanvasStore();
    const { container } = render(<PackAlerts canvasStore={canvasStore} />);
    expect(container.childElementCount).toBe(0);
    canvasStore.setState({ packs: { alpha: { state: 'loaded' }, beta: { state: 'loading' } } });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
