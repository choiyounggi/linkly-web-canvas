import styles from './SmallScreenNotice.module.css';

export function SmallScreenNotice() {
  return (
    <main className={styles.notice} data-testid="small-screen-notice">
      <h1 className={styles.brand}>Linkly Canvas</h1>
      <p className={styles.message}>
        Linkly Canvas는 데스크톱 화면(폭 768px 이상)에서 사용할 수 있습니다
      </p>
    </main>
  );
}
