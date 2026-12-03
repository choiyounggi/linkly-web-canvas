import { EmptyState } from './EmptyState';
import styles from './Inspector.module.css';

export function Inspector() {
  return (
    <aside className={styles.inspector} aria-labelledby="inspector-title">
      <h2 id="inspector-title" className={styles.title}>
        속성
      </h2>
      <div className={styles.body}>
        <EmptyState
          testId="inspector-empty"
          title="선택한 요소가 없습니다"
          hint="캔버스에서 요소를 선택하면 여기에서 속성을 고칠 수 있습니다."
        />
      </div>
    </aside>
  );
}
