import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { CodegenClient } from '../codeview/codegenClient';
import { CodePanel, type CodePanelBlock } from '../codeview/CodePanel';
import { InspectorPanel } from '../inspector/InspectorPanel';
import { rovingIndex } from './keyboard';
import { readRightPanelTab, writeRightPanelTab, type RightPanelTab } from './rightPanelStorage';
import styles from './RightPanel.module.css';

const TABS: readonly { id: RightPanelTab; label: string }[] = [
  { id: 'props', label: '속성' },
  { id: 'code', label: '코드' },
];

const tabId = (id: RightPanelTab) => `right-panel-tab-${id}`;
const tabPanelId = (id: RightPanelTab) => `right-panel-tabpanel-${id}`;

/** The property panel and the generated code, as two tabs. */
export function RightPanel({
  codegenClient,
  codeBlocked,
}: {
  codegenClient: CodegenClient;
  /** Set while the project is loading or failed to load: no code is generated then. */
  codeBlocked: CodePanelBlock;
}) {
  const [activeTab, setActiveTab] = useState(readRightPanelTab);
  const tabRefs = useRef(new Map<RightPanelTab, HTMLButtonElement>());

  useEffect(() => {
    writeRightPanelTab(activeTab);
  }, [activeTab]);

  const onTabKeyDown = (event: ReactKeyboardEvent, index: number) => {
    const next = rovingIndex(event.key, index, TABS.length);
    const tab = next === null ? undefined : TABS[next];
    if (!tab) return;
    event.preventDefault();
    setActiveTab(tab.id);
    tabRefs.current.get(tab.id)?.focus();
  };

  return (
    <aside className={styles.panel} aria-label="속성과 코드" data-testid="right-panel">
      <div role="tablist" aria-label="오른쪽 패널 탭" className={styles.tablist}>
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
      {TABS.map((tab) => (
        <div
          key={tab.id}
          role="tabpanel"
          id={tabPanelId(tab.id)}
          className={tab.id === 'code' ? styles.codePanel : styles.tabpanel}
          aria-labelledby={tabId(tab.id)}
          hidden={tab.id !== activeTab}
        >
          {tab.id === 'props' ? (
            <InspectorPanel />
          ) : (
            <CodePanel client={codegenClient} active={activeTab === 'code'} blocked={codeBlocked} />
          )}
        </div>
      ))}
    </aside>
  );
}
