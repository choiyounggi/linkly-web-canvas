import { useDraggable } from '@dnd-kit/core';
import { useId, useMemo } from 'react';
import { EmptyState } from '../shell/EmptyState';
import { filterPalette, type PaletteEntry, type PaletteSource } from './paletteSource';
import styles from './Palette.module.css';

export const PALETTE_QUERY_MAX_LENGTH = 64;

/** What a palette item can do; without it items are shown but do nothing. */
export interface PaletteActions {
  /** False: the item is aria-disabled and can be neither dragged nor inserted. */
  canCreate(entryId: string): boolean;
  /** Enter on an item: insert it where the selection says (see canvasCommands). */
  insert(entryId: string): void;
}

/** dnd-kit `data` of a dragged palette item. */
export interface PaletteDragData {
  entryId: string;
  name: string;
}

function PaletteItem({ entry, actions }: { entry: PaletteEntry; actions?: PaletteActions }) {
  const enabled = actions?.canCreate(entry.id) ?? false;
  const data: PaletteDragData = { entryId: entry.id, name: entry.name };
  const { attributes, listeners, setNodeRef } = useDraggable({
    id: `palette:${entry.id}`,
    data,
    disabled: !enabled,
  });
  return (
    <button
      ref={setNodeRef}
      type="button"
      className={styles.item}
      data-testid="palette-item"
      data-entry-id={entry.id}
      data-entry-category={entry.category}
      {...attributes}
      {...listeners}
      aria-disabled={actions !== undefined && !enabled ? true : undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
        // Enter would also click the button; the click does nothing, but keep it to one action.
        event.preventDefault();
        if (enabled) actions?.insert(entry.id);
      }}
    >
      {entry.name}
    </button>
  );
}

/**
 * The search text lives with the caller so it survives this component
 * unmounting (the left panel drops its contents while collapsed).
 */
export function Palette({
  source,
  query,
  onQueryChange,
  actions,
}: {
  source: PaletteSource;
  query: string;
  onQueryChange: (query: string) => void;
  actions?: PaletteActions | undefined;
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
                    <PaletteItem entry={entry} {...(actions !== undefined && { actions })} />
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
