import { useEditorStore, useEditorStoreApi } from '../store';
import styles from './VersionBanner.module.css';
import { closeVersion } from './versionView';

/** Across the top while a past version is shown read-only: which one, and the way back. */
export function VersionBanner() {
  const editor = useEditorStoreApi();
  const version = useEditorStore((state) => state.viewing?.version);
  if (version === undefined) return null;
  return (
    <div className={styles.banner} role="status" data-testid="version-banner">
      <p className={styles.text}>
        버전 &apos;{version.name}&apos; (#{version.seq}) 보는 중 · 읽기 전용
      </p>
      <button type="button" className={styles.exit} onClick={() => closeVersion(editor)}>
        편집으로 돌아가기
      </button>
    </div>
  );
}
