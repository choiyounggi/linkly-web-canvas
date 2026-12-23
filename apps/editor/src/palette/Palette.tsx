import { useDraggable } from '@dnd-kit/core';
import { findInstances } from '@linkly/ir';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from 'zustand';
import { localEntryId } from '../canvas/createNode';
import { CYCLE_ENTRY_TITLE, wouldContainItself } from '../components/componentManage';
import { getPackAdder } from '../packs/packAdder';
import { ComponentRegisterDialog } from '../packs/ComponentRegisterDialog';
import { PackAddPanel, PackUpgradeHost } from '../packs/PackAddPanel';
import { useEditingAllowed, VIEWING_BLOCKED } from '../shell/editingAllowed';
import { EmptyState } from '../shell/EmptyState';
import { useProjectId } from '../shell/projectId';
import { useEditorStore, useEditorStoreApi } from '../store';
import { PackAlerts } from './PackAlerts';
import {
  filterPalette,
  packDisplayName,
  PROJECT_PACK_ID,
  type PaletteEntry,
  type PaletteSource,
} from './paletteSource';
import styles from './Palette.module.css';

export const PALETTE_QUERY_MAX_LENGTH = 64;

/** The heading of the document's own components, shown above every other group. */
export const LOCAL_GROUP_TITLE = '이 프로젝트의 컴포넌트';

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

function PaletteItem({
  entry,
  actions,
  blockedReason: ownBlockedReason,
  detail,
  packName,
}: {
  entry: PaletteEntry;
  actions?: PaletteActions;
  /** Why the item cannot be put here although `actions` could make it: disables it, shown as its title. */
  blockedReason?: string | undefined;
  /** A second line under the name. */
  detail?: string;
  /** The pack it comes from, shown small under the name and added to its name: "Button (MUI)". */
  packName?: string | undefined;
}) {
  const viewing = useEditorStore((state) => state.viewing !== null);
  const blockedReason = viewing ? VIEWING_BLOCKED : ownBlockedReason;
  const enabled = (actions?.canCreate(entry.id) ?? false) && blockedReason === undefined;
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
      className={packName === undefined ? styles.item : `${styles.item} ${styles.packItem}`}
      aria-label={packName === undefined ? undefined : `${entry.name} (${packName})`}
      data-testid="palette-item"
      data-entry-id={entry.id}
      data-entry-category={entry.category}
      {...attributes}
      {...listeners}
      aria-disabled={
        (actions !== undefined && !enabled) || blockedReason !== undefined || undefined
      }
      title={blockedReason}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
        // Enter would also click the button; the click does nothing, but keep it to one action.
        event.preventDefault();
        if (enabled) actions?.insert(entry.id);
      }}
    >
      {detail === undefined && packName === undefined ? (
        entry.name
      ) : (
        <>
          <span className={styles.itemName}>{entry.name}</span>
          <span className={styles.itemDetail}>{detail ?? packName}</span>
        </>
      )}
    </button>
  );
}

/**
 * The document's components, by name, each with its instance count and 편집
 * (open its original). While a component's original is shown, the ones whose
 * instance would make it contain itself are disabled.
 */
function LocalGroup({
  entries,
  headingId,
  actions,
}: {
  entries: readonly PaletteEntry[];
  headingId: string;
  actions?: PaletteActions | undefined;
}) {
  const editor = useEditorStoreApi();
  const doc = useEditorStore((state) => state.doc);
  const surface = useEditorStore((state) => state.surface);
  return (
    <section className={styles.group} aria-labelledby={headingId} data-testid="palette-local">
      <h2 id={headingId} className={styles.groupTitle}>
        {LOCAL_GROUP_TITLE}
      </h2>
      <ul className={styles.localItems}>
        {entries.map((entry) => {
          const componentId = entry.id.slice('local:'.length);
          const blocked =
            surface.kind === 'component' && wouldContainItself(doc, surface.id, componentId);
          return (
            <li key={entry.id} className={styles.localRow}>
              <PaletteItem
                entry={entry}
                {...(actions !== undefined && { actions })}
                blockedReason={blocked ? CYCLE_ENTRY_TITLE : undefined}
                detail={`인스턴스 ${findInstances(doc, componentId).length}`}
              />
              <button
                type="button"
                className={styles.editButton}
                aria-label={`${entry.name} 편집`}
                title="원본을 편집합니다"
                onClick={() => editor.getState().setSurface({ kind: 'component', id: componentId })}
              >
                편집
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export const REGISTER_UNAVAILABLE = '프로젝트를 연 뒤 쓸 수 있습니다';

/**
 * 컴포넌트 등록: opens its dialog over the editor; closing it brings focus
 * back here. Only with an open project that can be edited.
 */
function RegisterButton() {
  const projectId = useProjectId();
  const editingAllowed = useEditingAllowed();
  const viewing = useEditorStore((state) => state.viewing !== null);
  const available = projectId !== null && editingAllowed && !viewing;
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // The project reloading or going away closes the dialog for good, not just while it
  // lasts (state adjusted while rendering, as React suggests instead of an effect).
  if (open && !available) setOpen(false);
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={styles.addPackButton}
        aria-haspopup="dialog"
        aria-disabled={!available || undefined}
        title={available ? undefined : viewing ? VIEWING_BLOCKED : REGISTER_UNAVAILABLE}
        onClick={() => {
          if (available) setOpen(true);
        }}
      >
        컴포넌트 등록
      </button>
      {open &&
        available &&
        createPortal(
          <ComponentRegisterDialog
            key={projectId}
            projectId={projectId}
            onClose={() => {
              setOpen(false);
              buttonRef.current?.focus();
            }}
          />,
          document.body,
        )}
    </>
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
  const components = useEditorStore((state) => state.doc.components);
  const localEntries = useMemo(
    () =>
      Object.values(components)
        .map((component) => ({
          id: localEntryId(component.id),
          name: component.name,
          category: LOCAL_GROUP_TITLE,
        }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    [components],
  );
  const localShown = useMemo(
    () => filterPalette(localEntries, query)[0]?.entries ?? [],
    [localEntries, query],
  );
  const inputId = useId();
  const groupIdPrefix = useId();
  const packPanelId = useId();
  const editor = useEditorStoreApi();
  const packAdder = useMemo(() => getPackAdder(editor), [editor]);
  const [packsOpen, setPacksOpen] = useState(false);
  const packButtonRef = useRef<HTMLButtonElement>(null);
  const adapters = useStore(packAdder.store, (state) => state.list.adapters);
  const listStatus = useStore(packAdder.store, (state) => state.list.status);
  // An adapter-built pack shows its adapter's label, which only the adapter list has.
  const needsAdapterLabels = entries.some(
    (entry) => entry.pack !== undefined && entry.pack !== PROJECT_PACK_ID,
  );
  useEffect(() => {
    if (needsAdapterLabels && listStatus === 'idle') void packAdder.loadAdapters();
  }, [needsAdapterLabels, listStatus, packAdder]);

  return (
    <div className={styles.palette}>
      <PackAlerts />
      <PackUpgradeHost packAdder={packAdder} />
      <div className={styles.packButtons}>
        <button
          ref={packButtonRef}
          type="button"
          className={styles.addPackButton}
          aria-expanded={packsOpen}
          aria-controls={packsOpen ? packPanelId : undefined}
          onClick={() => setPacksOpen((open) => !open)}
        >
          팩 추가
        </button>
        <RegisterButton />
      </div>
      {packsOpen && (
        <div id={packPanelId}>
          <PackAddPanel
            packAdder={packAdder}
            onClose={() => {
              setPacksOpen(false);
              packButtonRef.current?.focus();
            }}
          />
        </div>
      )}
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
      {localShown.length > 0 && (
        <LocalGroup entries={localShown} headingId={`${groupIdPrefix}-local`} actions={actions} />
      )}
      {groups.length === 0 && localShown.length === 0 ? (
        entries.length === 0 && localEntries.length === 0 ? (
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
                    <PaletteItem
                      entry={entry}
                      {...(actions !== undefined && { actions })}
                      packName={
                        entry.pack === undefined ? undefined : packDisplayName(entry.pack, adapters)
                      }
                    />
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
