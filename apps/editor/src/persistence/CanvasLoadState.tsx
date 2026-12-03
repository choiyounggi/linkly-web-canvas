import type { PersistenceState } from './persistence';
import styles from './CanvasLoadState.module.css';

interface CanvasLoadStateProps {
  phase: Exclude<PersistenceState['phase'], 'ready'>;
  onRetry: () => void;
}

/** Stands in for the canvas until the project is loaded. */
export function CanvasLoadState({ phase, onRetry }: CanvasLoadStateProps) {
  return (
    <main className={styles.area} aria-label="캔버스" aria-busy={phase === 'loading'}>
      {phase === 'loading' ? (
        <p className={styles.box} data-testid="canvas-loading">
          문서를 불러오는 중…
        </p>
      ) : (
        <div className={styles.box} data-testid="canvas-load-failed" role="alert">
          <p>문서를 불러오지 못했습니다.</p>
          <button type="button" className={styles.retry} onClick={onRetry}>
            다시 불러오기
          </button>
        </div>
      )}
    </main>
  );
}
