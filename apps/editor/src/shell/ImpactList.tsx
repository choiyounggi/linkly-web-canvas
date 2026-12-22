// What a change set touched, by name: used by its detail and by the revert's conflicts.
import styles from './ChangeSetDetail.module.css';
import type { ImpactTarget } from './changeSetHistory';

export function ImpactList({ targets }: { targets: readonly ImpactTarget[] }) {
  return (
    <ul className={styles.targets}>
      {targets.map((target) => (
        <li key={target.key} className={styles.target} data-testid="impact-target">
          <span className={styles.kind}>{target.kind}</span>{' '}
          <span className={styles.targetName}>
            {target.name}
            {target.missing && ' (삭제됨)'}
          </span>
        </li>
      ))}
    </ul>
  );
}
