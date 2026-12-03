import { useRef, type KeyboardEvent } from 'react';
import { BREAKPOINTS, type BreakpointId } from './breakpoints';
import { rovingIndex } from './keyboard';
import styles from './TopBar.module.css';

interface TopBarProps {
  breakpoint: BreakpointId;
  onBreakpointChange: (id: BreakpointId) => void;
}

export function TopBar({ breakpoint, onBreakpointChange }: TopBarProps) {
  const radioRefs = useRef(new Map<BreakpointId, HTMLButtonElement>());

  const onRadioKeyDown = (event: KeyboardEvent, index: number) => {
    const next = rovingIndex(event.key, index, BREAKPOINTS.length);
    const target = next === null ? undefined : BREAKPOINTS[next];
    if (!target) return;
    event.preventDefault();
    onBreakpointChange(target.id);
    radioRefs.current.get(target.id)?.focus();
  };

  return (
    <header className={styles.topbar}>
      <h1 className={styles.brand}>Linkly Canvas</h1>
      <div role="radiogroup" aria-label="편집 화면 폭" className={styles.segmented}>
        {BREAKPOINTS.map((item, index) => {
          const checked = item.id === breakpoint;
          return (
            <button
              key={item.id}
              ref={(element) => {
                if (element) radioRefs.current.set(item.id, element);
                else radioRefs.current.delete(item.id);
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              className={styles.segment}
              onClick={() => onBreakpointChange(item.id)}
              onKeyDown={(event) => onRadioKeyDown(event, index)}
            >
              {item.name}
            </button>
          );
        })}
      </div>
      <div className={styles.actions}>
        <button type="button" className={styles.action} disabled title="준비 중">
          코드 보기
        </button>
        <button type="button" className={styles.action} disabled title="준비 중">
          내보내기
        </button>
      </div>
    </header>
  );
}
