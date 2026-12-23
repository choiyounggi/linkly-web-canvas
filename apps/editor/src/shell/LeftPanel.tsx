import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
} from 'react';
import { flushSync } from 'react-dom';
import { LayersPanel } from '../layers/LayersPanel';
import { usePersistenceState, type Persistence } from '../persistence';
import { Palette, type PaletteActions } from '../palette/Palette';
import type { PaletteSource } from '../palette/paletteSource';
import { TokenPanel } from '../tokens/TokenPanel';
import { ChangeSets } from './ChangeSets';
import { EmptyState } from './EmptyState';
import { rovingIndex, togglePanelShortcutLabel } from './keyboard';
import { readLeftPanelCollapsed, writeLeftPanelCollapsed } from './leftPanelStorage';
import styles from './LeftPanel.module.css';
import { Versions } from './Versions';

const TABS = [
  { id: 'tools', label: '도구', abbr: '도' },
  { id: 'layers', label: '레이어', abbr: '레' },
  { id: 'history', label: '기록', abbr: '기' },
  { id: 'tokens', label: '토큰', abbr: '토' },
] as const;

type TabId = (typeof TABS)[number]['id'];

const PANEL_ID = 'left-panel';
const tabId = (id: TabId) => `left-panel-tab-${id}`;
const tabPanelId = (id: TabId) => `left-panel-tabpanel-${id}`;

/** What the editor keymap calls when ⌘\ (Ctrl+\) is pressed. */
export interface LeftPanelHandle {
  toggle(): void;
}

export function LeftPanel({
  paletteSource,
  paletteActions,
  persistence,
  ref,
}: {
  paletteSource: PaletteSource;
  paletteActions?: PaletteActions;
  /** The server project; without one (a local document) the 기록 tab has no change sets. */
  persistence?: Persistence | undefined;
  ref?: Ref<LeftPanelHandle>;
}) {
  const hasProject = (usePersistenceState(persistence)?.projectId ?? null) !== null;
  const [collapsed, setCollapsed] = useState(readLeftPanelCollapsed);
  // Both live here, not in the tab contents, so collapsing (which unmounts them) keeps them.
  const [activeTab, setActiveTab] = useState<TabId>('tools');
  const [paletteQuery, setPaletteQuery] = useState('');
  const toggleRef = useRef<HTMLButtonElement>(null);
  const tabRefs = useRef(new Map<TabId, HTMLButtonElement>());

  useEffect(() => {
    writeLeftPanelCollapsed(collapsed);
  }, [collapsed]);

  useImperativeHandle(
    ref,
    () => ({
      toggle() {
        const hadFocus = document.activeElement !== document.body;
        flushSync(() => setCollapsed((value) => !value));
        // The focused control (search box, tab) may have just unmounted.
        if (hadFocus && document.activeElement === document.body) toggleRef.current?.focus();
      },
    }),
    [],
  );

  const focusTab = (id: TabId) => tabRefs.current.get(id)?.focus();

  const onTabKeyDown = (event: ReactKeyboardEvent, index: number) => {
    const next = rovingIndex(event.key, index, TABS.length);
    const tab = next === null ? undefined : TABS[next];
    if (!tab) return;
    event.preventDefault();
    setActiveTab(tab.id);
    focusTab(tab.id);
  };

  const openTab = (id: TabId) => {
    flushSync(() => {
      setActiveTab(id);
      setCollapsed(false);
    });
    focusTab(id);
  };

  const shortcut = togglePanelShortcutLabel(navigator.platform);
  const toggleLabel = collapsed ? '도구 모음 펼치기' : '도구 모음 접기';

  return (
    <aside
      id={PANEL_ID}
      className={collapsed ? styles.rail : styles.panel}
      aria-label="도구 모음"
      data-testid="left-panel"
    >
      <div className={styles.header}>
        {collapsed ? null : (
          <div role="tablist" aria-label="도구 모음 탭" className={styles.tablist}>
            {TABS.map((tab, index) => {
              const selected = tab.id === activeTab;
              return (
                <button
                  key={tab.id}
                  ref={(element) => {
                    if (element) tabRefs.current.set(tab.id, element);
                    else tabRefs.current.delete(tab.id);
                  }}
                  type="button"
                  role="tab"
                  id={tabId(tab.id)}
                  className={styles.tab}
                  aria-selected={selected}
                  aria-controls={tabPanelId(tab.id)}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setActiveTab(tab.id)}
                  onKeyDown={(event) => onTabKeyDown(event, index)}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        )}
        <button
          ref={toggleRef}
          type="button"
          className={styles.toggle}
          aria-label={toggleLabel}
          aria-expanded={!collapsed}
          aria-controls={PANEL_ID}
          title={`${toggleLabel} (${shortcut})`}
          onClick={() => setCollapsed((value) => !value)}
        >
          {collapsed ? '펼치기' : '접기'}
        </button>
      </div>
      {collapsed ? (
        <div className={styles.railTabs}>
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={styles.railTab}
              data-active={tab.id === activeTab}
              aria-current={tab.id === activeTab ? 'true' : undefined}
              aria-label={tab.label}
              title={tab.label}
              onClick={() => openTab(tab.id)}
            >
              {tab.abbr}
            </button>
          ))}
        </div>
      ) : (
        TABS.map((tab) => (
          <div
            key={tab.id}
            role="tabpanel"
            id={tabPanelId(tab.id)}
            className={styles.tabpanel}
            aria-labelledby={tabId(tab.id)}
            hidden={tab.id !== activeTab}
            tabIndex={tab.id === 'tools' ? undefined : 0}
          >
            {tab.id === 'tools' ? (
              <Palette
                source={paletteSource}
                query={paletteQuery}
                onQueryChange={setPaletteQuery}
                actions={paletteActions}
              />
            ) : tab.id === 'layers' ? (
              <LayersPanel />
            ) : tab.id === 'tokens' ? (
              <TokenPanel visible={tab.id === activeTab} />
            ) : persistence !== undefined && hasProject ? (
              <>
                <Versions persistence={persistence} visible={tab.id === activeTab} />
                <ChangeSets persistence={persistence} visible={tab.id === activeTab} />
              </>
            ) : (
              <EmptyState
                testId="history-empty"
                title="아직 변경 기록이 없습니다"
                hint="편집할 때마다 여기에 순서대로 쌓입니다."
              />
            )}
          </div>
        ))
      )}
    </aside>
  );
}
