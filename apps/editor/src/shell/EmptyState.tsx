import type { Ref } from 'react';
import styles from './EmptyState.module.css';

interface EmptyStateProps {
  testId: string;
  title: string;
  hint: string;
  /** Given when a caller moves focus here; makes the area focusable by script only. */
  ref?: Ref<HTMLDivElement>;
}

export function EmptyState({ testId, title, hint, ref }: EmptyStateProps) {
  return (
    <div
      ref={ref}
      className={styles.empty}
      data-testid={testId}
      tabIndex={ref === undefined ? undefined : -1}
    >
      <p className={styles.title}>{title}</p>
      <p className={styles.hint}>{hint}</p>
    </div>
  );
}
