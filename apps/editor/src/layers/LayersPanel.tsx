import { firstRootId } from '../canvas/runtimeBridge';
import { EmptyState } from '../shell/EmptyState';
import { useEditorStore } from '../store';
import { LayerTree } from './LayerTree';

/** The 레이어 tab of the left panel: the node tree of the page the canvas shows. */
export function LayersPanel() {
  const doc = useEditorStore((state) => state.doc);
  const rootId = firstRootId(doc);
  const root = rootId === null ? undefined : doc.nodes[rootId];
  if (rootId === null || root === undefined) {
    return (
      <EmptyState
        testId="layers-empty"
        title="페이지가 없습니다"
        hint="페이지를 만들면 여기에 층 구조가 보입니다."
      />
    );
  }
  if (root.children.length === 0) {
    return (
      <EmptyState
        testId="layers-empty"
        title="아직 요소가 없습니다"
        hint="캔버스에 컴포넌트를 놓으면 여기에 층 구조가 보입니다."
      />
    );
  }
  return <LayerTree doc={doc} rootId={rootId} />;
}
