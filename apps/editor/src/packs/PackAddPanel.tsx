import { useEffect, useId, useRef } from 'react';
import { useStore } from 'zustand';
import { useEditorStore } from '../store';
import {
  BUILDS_DISABLED_TEXT,
  packRowStatus,
  type AdapterSummary,
  type PackAdder,
  type PackRowStatus,
} from './packAdder';
import styles from './PackAddPanel.module.css';

const BUTTON_TEXT: Readonly<Record<PackRowStatus, string>> = {
  idle: '추가',
  building: '빌드 중…',
  added: '추가됨',
};

function AdapterRow({ adapter, packAdder }: { adapter: AdapterSummary; packAdder: PackAdder }) {
  const packs = useEditorStore((state) => state.doc.packs);
  const building = useStore(packAdder.store, (state) => state.building);
  const error = useStore(packAdder.store, (state) => state.errors[adapter.id]);
  const status = packRowStatus(adapter.id, packs, building);
  const labelId = useId();
  return (
    <li className={styles.row} data-testid="pack-add-row" data-pack-id={adapter.id}>
      <div className={styles.rowMain}>
        <span id={labelId} className={styles.rowLabel}>
          {adapter.label} {adapter.version} · 컴포넌트 {adapter.components}개
        </span>
        {/* aria-disabled, not disabled: a disabled button drops its focus to body, and
            Esc would then no longer reach the panel. */}
        <button
          type="button"
          className={styles.addButton}
          aria-describedby={labelId}
          aria-busy={status === 'building' || undefined}
          aria-disabled={status !== 'idle' || undefined}
          onClick={() => {
            if (status === 'idle') void packAdder.add(adapter.id);
          }}
        >
          {BUTTON_TEXT[status]}
        </button>
      </div>
      {error !== undefined && status === 'idle' && (
        <p role="alert" className={styles.alert} data-testid="pack-add-error">
          {error}
        </p>
      )}
    </li>
  );
}

/**
 * The adapters the server can build, each with 추가 / 빌드 중… / 추가됨. Opened
 * inside the palette (not a dialog); 닫기 or Esc closes it. Builds keep going
 * after it closes: they live in `packAdder`.
 */
export function PackAddPanel({
  packAdder,
  onClose,
}: {
  packAdder: PackAdder;
  onClose: () => void;
}) {
  const list = useStore(packAdder.store, (state) => state.list);
  const buildsDisabled = useStore(packAdder.store, (state) => state.buildsDisabled);
  const headingId = useId();
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    void packAdder.loadAdapters();
    panelRef.current?.focus();
  }, [packAdder]);

  return (
    <section
      ref={panelRef}
      className={styles.panel}
      aria-labelledby={headingId}
      data-testid="pack-add-panel"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        event.stopPropagation();
        onClose();
      }}
    >
      <div className={styles.header}>
        <h2 id={headingId} className={styles.title}>
          팩 추가
        </h2>
        <button
          type="button"
          className={styles.closeButton}
          aria-label="팩 목록 닫기"
          onClick={onClose}
        >
          닫기
        </button>
      </div>
      {buildsDisabled && (
        <p role="alert" className={styles.alert} data-testid="pack-builds-disabled">
          {BUILDS_DISABLED_TEXT}
        </p>
      )}
      {list.status === 'failed' && (
        <div className={styles.listError}>
          <p role="alert" className={styles.alert}>
            {list.message}
          </p>
          <button
            type="button"
            className={styles.closeButton}
            onClick={() => void packAdder.loadAdapters()}
          >
            다시 시도
          </button>
        </div>
      )}
      {list.adapters.length === 0 ? (
        list.status === 'ready' ? (
          <p className={styles.note}>추가할 수 있는 팩이 없습니다.</p>
        ) : list.status === 'loading' || list.status === 'idle' ? (
          <p className={styles.note} role="status">
            팩 목록을 불러오는 중…
          </p>
        ) : null
      ) : (
        <ul className={styles.rows}>
          {list.adapters.map((adapter) => (
            <AdapterRow key={adapter.id} adapter={adapter} packAdder={packAdder} />
          ))}
        </ul>
      )}
    </section>
  );
}
