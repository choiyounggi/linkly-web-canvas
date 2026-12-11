// The style state tabs above the style section: 기본 edits the base style,
// the others one interaction state's layer (and the canvas previews it).
import type { InteractionState } from '@linkly/ir';
import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { rovingIndex } from '../shell/keyboard';
import styles from './Inspector.module.css';

const TABS: readonly { state: InteractionState | null; label: string }[] = [
  { state: null, label: '기본' },
  { state: 'hover', label: '마우스 올림' },
  { state: 'active', label: '누름' },
  { state: 'focus', label: '포커스' },
  { state: 'disabled', label: '비활성' },
];

/**
 * A tablist of the five tabs and the panel holding `children`. While
 * `blocked` is set every tab is aria-disabled, described by that text, and
 * neither a click nor an arrow key changes `value`.
 */
export function StateTabs({
  value,
  onChange,
  blocked,
  children,
}: {
  value: InteractionState | null;
  onChange: (state: InteractionState | null) => void;
  blocked: string | null;
  children: ReactNode;
}) {
  const baseId = useId();
  const tabId = (state: InteractionState | null) => `${baseId}-tab-${state ?? 'base'}`;
  const panelId = `${baseId}-panel`;
  const blockedId = `${baseId}-blocked`;
  const refs = useRef(new Map<InteractionState | null, HTMLButtonElement>());

  const choose = (state: InteractionState | null) => {
    if (blocked === null && state !== value) onChange(state);
  };
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const next = rovingIndex(event.key, index, TABS.length);
    const tab = next === null ? undefined : TABS[next];
    if (tab === undefined) return;
    event.preventDefault();
    choose(tab.state);
    refs.current.get(tab.state)?.focus();
  };

  return (
    <>
      <div className={styles.stateTabs}>
        <div role="tablist" aria-label="스타일 상태" className={styles.stateTablist}>
          {TABS.map((tab, index) => {
            const selected = tab.state === value;
            return (
              <button
                key={tab.label}
                ref={(element) => {
                  if (element) refs.current.set(tab.state, element);
                  else refs.current.delete(tab.state);
                }}
                type="button"
                role="tab"
                id={tabId(tab.state)}
                className={styles.stateTab}
                data-state={tab.state ?? 'base'}
                aria-selected={selected}
                aria-controls={panelId}
                aria-disabled={blocked !== null ? true : undefined}
                aria-describedby={blocked !== null ? blockedId : undefined}
                tabIndex={selected ? 0 : -1}
                onClick={() => choose(tab.state)}
                onKeyDown={(event) => onKeyDown(event, index)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        {blocked !== null && (
          <p id={blockedId} className={styles.hint} data-testid="state-tabs-blocked">
            {blocked}
          </p>
        )}
      </div>
      <div role="tabpanel" id={panelId} aria-labelledby={tabId(value)}>
        {children}
      </div>
    </>
  );
}
