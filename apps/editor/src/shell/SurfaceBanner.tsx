import { findInstances } from '@linkly/ir';
import { useStore } from 'zustand';
import {
  surfaceSessionStore as defaultSession,
  type SurfaceSessionStore,
} from '../canvas/surfaceSession';
import { surfaceIn, useEditorStore } from '../store';
import styles from './SurfaceBanner.module.css';

/** "인스턴스 N곳에 반영", or "인스턴스 없음" for none. */
export const instanceCountText = (count: number): string =>
  count === 0 ? '인스턴스 없음' : `인스턴스 ${count}곳에 반영`;

/**
 * Above the canvas while a component's original is shown: which component,
 * how many instances follow it, the way back (the outer original or the page),
 * and why the last delete or insert was refused. Nothing on the page.
 */
export function SurfaceBanner({
  onExit,
  session = defaultSession,
}: {
  onExit: () => void;
  session?: SurfaceSessionStore;
}) {
  const component = useEditorStore((state) => {
    const surface = surfaceIn(state.doc, state.surface);
    return surface.kind === 'component' ? state.doc.components[surface.id] : undefined;
  });
  const count = useEditorStore((state) =>
    component === undefined ? 0 : findInstances(state.doc, component.id).length,
  );
  const message = useStore(session, (state) => state.message);
  // Where 돌아가기 leads: the original this one was entered from, else the page.
  const top = useStore(session, (state) => state.entered.at(-1));
  const backName = useEditorStore((state) =>
    top !== undefined && top.component === component?.id && top.from.kind === 'component'
      ? state.doc.components[top.from.id]?.name
      : undefined,
  );
  if (component === undefined) return null;
  return (
    <div className={styles.banner} role="status" data-testid="surface-banner">
      <p className={styles.text} data-testid="surface-banner-text">
        컴포넌트 원본 편집 중 · <strong>{component.name}</strong> · {instanceCountText(count)}
      </p>
      <button type="button" className={styles.exit} onClick={onExit}>
        {backName === undefined ? '페이지로 돌아가기' : `${backName} 원본으로 돌아가기`}
      </button>
      {message !== null && (
        <p className={styles.message} data-testid="surface-banner-message">
          {message}
        </p>
      )}
    </div>
  );
}
