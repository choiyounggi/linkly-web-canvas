// The property panel body: what the right panel shows for the current
// selection. Every confirmed edit is one dispatch, so one undo step.
import type { CanvasNode, NodeKind, Op } from '@linkly/ir';
import { useId } from 'react';
import { useStore } from 'zustand';
import { canvasStore } from '../canvas/canvasStore';
import { nodeLabel } from '../model/nodeModel';
import { useSelection } from '../selection/selectionStore';
import { EmptyState } from '../shell/EmptyState';
import { useEditorStore } from '../store';
import { CommitInput } from './CommitInput';
import { Field } from './fields';
import { LayoutSection } from './LayoutSection';
import { parseText } from './parse';
import { findManifest, PropsSection } from './PropsSection';
import { StyleSection } from './StyleSection';
import styles from './Inspector.module.css';

const KIND_LABEL: Record<NodeKind, string> = {
  frame: '프레임',
  text: '텍스트',
  image: '이미지',
  element: 'HTML 요소',
  instance: '컴포넌트',
  'code-island': '코드',
};

export function InspectorPanel() {
  const selected = useSelection((state) => state.selected);
  const primary = selected.at(-1);
  const node = useEditorStore((state) =>
    primary === undefined ? undefined : state.doc.nodes[primary],
  );

  if (node === undefined) {
    return (
      <EmptyState
        testId="inspector-empty"
        title="선택한 요소가 없습니다"
        hint="캔버스에서 요소를 선택하면 여기에서 속성을 고칠 수 있습니다."
      />
    );
  }
  if (selected.length > 1) {
    return (
      <div className={styles.multi} data-testid="inspector-multi">
        <p className={styles.multiTitle}>{selected.length}개 선택됨</p>
        <p className={styles.hint}>여러 요소를 한 번에 고치는 기능은 아직 없습니다.</p>
      </div>
    );
  }
  // Remounting per node: a value typed and not confirmed is confirmed to the old node on the way out.
  return <NodeInspector key={node.id} node={node} />;
}

function NodeInspector({ node }: { node: CanvasNode }) {
  const textId = useId();
  const dispatchOps = useEditorStore((state) => state.dispatch);
  const breakpoint = useEditorStore((state) => state.breakpoint);
  const tokens = useEditorStore((state) => state.doc.tokens);
  const inFreeParent = useEditorStore((state) => {
    const parent = state.getParent(node.id);
    return parent !== undefined && state.doc.nodes[parent]?.layout.mode === 'free';
  });
  const palette = useStore(canvasStore, (state) => state.palette);
  const dispatch = (op: Op) => {
    const result = dispatchOps(op);
    if (!result.ok) console.error('The property panel made an op the store refused:', result.error);
  };

  const component =
    node.component?.source === 'pack' ? `${node.component.pack}/${node.component.name}` : undefined;

  return (
    <div className={styles.panel}>
      <header className={styles.head}>
        <p className={styles.nodeName} data-testid="inspector-node-label">
          {nodeLabel(node)}
        </p>
        <p className={styles.hint}>
          {KIND_LABEL[node.kind]}
          {component !== undefined && ` · ${component}`}
        </p>
      </header>
      {node.kind === 'instance' && (
        <PropsSection node={node} manifest={findManifest(node, palette)} dispatch={dispatch} />
      )}
      {node.kind === 'text' && (
        <section className={styles.section} aria-labelledby="inspector-text-title">
          <h3 id="inspector-text-title" className={styles.sectionTitle}>
            텍스트
          </h3>
          <Field field="text" label="내용" htmlFor={textId}>
            <CommitInput
              id={textId}
              value={node.text ?? ''}
              parse={parseText}
              multiline
              onCommit={(text) => {
                if (text !== (node.text ?? '')) dispatch({ t: 'setText', id: node.id, text });
              }}
            />
          </Field>
        </section>
      )}
      {(node.layout.mode !== 'none' || node.kind === 'frame') && (
        <LayoutSection node={node} breakpoint={breakpoint} tokens={tokens} dispatch={dispatch} />
      )}
      <StyleSection
        node={node}
        breakpoint={breakpoint}
        inFreeParent={inFreeParent}
        tokens={tokens}
        dispatch={dispatch}
      />
    </div>
  );
}
