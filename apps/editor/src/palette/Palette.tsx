import { useId, useMemo } from 'react';
import { EmptyState } from '../shell/EmptyState';
import { filterPalette, type PaletteSource } from './paletteSource';
import styles from './Palette.module.css';

export const PALETTE_QUERY_MAX_LENGTH = 64;

/**
 * The search text lives with the caller so it survives this component
 * unmounting (the left panel drops its contents while collapsed).
 */
export function Palette({
  source,
  query,
  onQueryChange,
}: {
  source: PaletteSource;
  query: string;
  onQueryChange: (query: string) => void;
}) {
  const entries = useMemo(() => source.list(), [source]);
  const groups = useMemo(() => filterPalette(entries, query), [entries, query]);
  const inputId = useId();
  const groupIdPrefix = useId();

  return (
    <div className={styles.palette}>
      <div className={styles.search}>
        <label className={styles.searchLabel} htmlFor={inputId}>
          컴포넌트 검색
        </label>
        <input
          id={inputId}
          className={styles.searchInput}
          type="search"
          value={query}
          maxLength={PALETTE_QUERY_MAX_LENGTH}
          placeholder="이름으로 찾기"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onQueryChange(event.target.value)}
        />
      </div>
      {groups.length === 0 ? (
        entries.length === 0 ? (
          <EmptyState
            testId="palette-empty"
            title="사용할 수 있는 컴포넌트가 없습니다"
            hint="컴포넌트 목록을 불러오면 여기에 나타납니다."
          />
        ) : (
          <EmptyState
            testId="palette-empty"
            title="검색 결과가 없습니다"
            hint="다른 이름으로 검색해 보세요."
          />
        )
      ) : (
        groups.map((group, index) => {
          const headingId = `${groupIdPrefix}-${index}`;
          return (
            <section key={group.category} className={styles.group} aria-labelledby={headingId}>
              <h2 id={headingId} className={styles.groupTitle}>
                {group.category}
              </h2>
              <ul className={styles.items}>
                {group.entries.map((entry) => (
                  <li key={entry.id}>
                    {/* Dragging onto the canvas arrives in T1.9; a click does nothing yet. */}
                    <button
                      type="button"
                      className={styles.item}
                      data-testid="palette-item"
                      data-entry-id={entry.id}
                      data-entry-category={entry.category}
                    >
                      {entry.name}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
    </div>
  );
}
