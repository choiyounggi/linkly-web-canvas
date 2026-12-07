import { useLayoutEffect, useRef } from 'react';
import { EmptyState } from '../shell/EmptyState';
import { surfaceIn, surfaceRootId, useEditorStore } from '../store';
import { LayerTree } from './LayerTree';
import styles from './LayersPanel.module.css';

/**
 * The 레이어 tab of the left panel: the node tree the canvas shows, the page's
 * or, while a component's original is edited, the component's under its name.
 */
export function LayersPanel() {
  const doc = useEditorStore((state) => state.doc);
  const surface = useEditorStore((state) => surfaceIn(state.doc, state.surface));
  const component = surface.kind === 'component' ? doc.components[surface.id] : undefined;
  const heading = component !== undefined && (
    <p className={styles.surface} data-testid="layers-surface">
      {component.name} 원본
    </p>
  );
  return (
    <div className={styles.panel}>
      {heading}
      <div className={styles.body}>
        <SurfaceLayers rootId={surfaceRootId(doc, surface)} rootRow={component !== undefined} />
      </div>
    </div>
  );
}

/** `rootRow`: a component original, whose root is the first row (so never empty). */
function SurfaceLayers({ rootId, rootRow }: { rootId: string | null; rootRow: boolean }) {
  const doc = useEditorStore((state) => state.doc);
  /** True while DOM focus is in the tree; kept by LayerTree, read here when the tree goes away. */
  const focusInTree = useRef(false);
  const emptyRef = useRef<HTMLDivElement>(null);

  // The last row went away with focus on it: focus the empty state, not the page body.
  useLayoutEffect(() => {
    if (!focusInTree.current || emptyRef.current === null) return;
    focusInTree.current = false;
    emptyRef.current.focus();
  });

  const root = rootId === null ? undefined : doc.nodes[rootId];
  if (rootId === null || root === undefined) {
    return (
      <EmptyState
        ref={emptyRef}
        testId="layers-empty"
        title="페이지가 없습니다"
        hint="페이지를 만들면 여기에 층 구조가 보입니다."
      />
    );
  }
  if (root.children.length === 0 && !rootRow) {
    return (
      <EmptyState
        ref={emptyRef}
        testId="layers-empty"
        title="아직 요소가 없습니다"
        hint="캔버스에 컴포넌트를 놓으면 여기에 층 구조가 보입니다."
      />
    );
  }
  return <LayerTree doc={doc} rootId={rootId} focusInside={focusInTree} rootRow={rootRow} />;
}
