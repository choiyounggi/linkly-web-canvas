import { BREAKPOINTS, type BreakpointId } from './breakpoints';
import styles from './CanvasArea.module.css';

export function CanvasArea({ breakpoint }: { breakpoint: BreakpointId }) {
  const current = BREAKPOINTS.find((item) => item.id === breakpoint) ?? BREAKPOINTS[0];
  return (
    <main className={styles.canvas} aria-label="캔버스">
      <p className={styles.label} data-testid="canvas-label">
        {current.name} · {current.width}px
      </p>
      <div className={styles.stage}>
        <p className={styles.empty} data-testid="canvas-empty">
          왼쪽 도구 모음에서 컴포넌트를 끌어다 놓으세요
        </p>
      </div>
    </main>
  );
}
