import { useStore } from 'zustand';
import { canvasStore as defaultCanvasStore, type CanvasStore } from '../canvas/canvasStore';
import { packFailureText } from '../canvas/packFiles';
import styles from './Palette.module.css';

/** One alert line per pinned pack that did not load; nothing when every pack loaded. */
export function PackAlerts({ canvasStore = defaultCanvasStore }: { canvasStore?: CanvasStore }) {
  const packs = useStore(canvasStore, (state) => state.packs);
  const failed = Object.entries(packs).filter(([, pack]) => pack.state === 'failed');
  if (failed.length === 0) return null;
  return (
    <div className={styles.packAlerts}>
      {failed.map(([id, pack]) => (
        <p key={id} role="alert" className={styles.packAlert} data-testid="pack-alert">
          {packFailureText(id, pack.message ?? '')}
        </p>
      ))}
    </div>
  );
}
