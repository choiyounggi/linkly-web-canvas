import { EmptyState } from '../shell/EmptyState';

/** The 레이어 tab of the left panel. T1.11 replaces this with the layer tree. */
export function LayersPanel() {
  return (
    <EmptyState
      testId="layers-empty"
      title="아직 요소가 없습니다"
      hint="캔버스에 컴포넌트를 놓으면 여기에 층 구조가 보입니다."
    />
  );
}
