import { InspectorPanel } from '../inspector/InspectorPanel';
import styles from './Inspector.module.css';

export function Inspector() {
  return (
    <aside className={styles.inspector} aria-labelledby="inspector-title">
      <h2 id="inspector-title" className={styles.title}>
        속성
      </h2>
      <div className={styles.body}>
        <InspectorPanel />
      </div>
    </aside>
  );
}
