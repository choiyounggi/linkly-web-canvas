import { useLayoutEffect, useRef } from 'react';
import { firstRootId } from '../canvas/runtimeBridge';
import { EmptyState } from '../shell/EmptyState';
import { useEditorStore } from '../store';
import { LayerTree } from './LayerTree';

/** The 레이어 tab of the left panel: the node tree of the page the canvas shows. */
export function LayersPanel() {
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

  const rootId = firstRootId(doc);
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
  if (root.children.length === 0) {
    return (
      <EmptyState
        ref={emptyRef}
        testId="layers-empty"
        title="아직 요소가 없습니다"
        hint="캔버스에 컴포넌트를 놓으면 여기에 층 구조가 보입니다."
      />
    );
  }
  return <LayerTree doc={doc} rootId={rootId} focusInside={focusInTree} />;
}
