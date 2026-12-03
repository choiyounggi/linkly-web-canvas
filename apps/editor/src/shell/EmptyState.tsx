import styles from './EmptyState.module.css';

interface EmptyStateProps {
  testId: string;
  title: string;
  hint: string;
}

export function EmptyState({ testId, title, hint }: EmptyStateProps) {
  return (
    <div className={styles.empty} data-testid={testId}>
      <p className={styles.title}>{title}</p>
      <p className={styles.hint}>{hint}</p>
    </div>
  );
}
