// The property panel body: what the right panel shows for the current
// selection. Every confirmed edit is one dispatch, so one undo step.
import type { Breakpoint, CanvasNode, NodeId, NodeKind, Op, VariantDef } from '@linkly/ir';
import { useEffect, useId, useState } from 'react';
import { useStore } from 'zustand';
import { canvasStore } from '../canvas/canvasStore';
import { extractDialogStore } from '../components/componentActions';
import { errorText, extractBlockReason, type ErrorText } from '../components/componentModel';
import {
  isEffectivelyLocked,
  isOutsideFreeParent,
  nodeLabel,
  parentLayoutAt,
} from '../model/nodeModel';
import { useSelection } from '../selection/selectionStore';
import { BREAKPOINTS } from '../shell/breakpoints';
import { useEditingAllowed, VIEWING_BLOCKED } from '../shell/editingAllowed';
import { EmptyState } from '../shell/EmptyState';
import { useEditorStore } from '../store';
import { CommitInput } from './CommitInput';
import { ComponentPanel } from './ComponentPanel';
import { Field } from './fields';
import { LayoutSection } from './LayoutSection';
import { LocalInstanceSection } from './LocalInstanceSection';
import { parseText } from './parse';
import { findManifest, PropsSection } from './PropsSection';
import { StateTabs } from './StateTabs';
import { StyleSection, type VariantEdit } from './StyleSection';
import { VariantTargetBar } from './VariantTargetBar';
import styles from './Inspector.module.css';

const KIND_LABEL: Record<NodeKind, string> = {
  frame: '프레임',
  text: '텍스트',
  image: '이미지',
  element: 'HTML 요소',
  instance: '컴포넌트',
  'code-island': '코드',
};

/** The warning under the node's name when it is drawn outside its free parent. */
export function outsideParentText(breakpoint: Breakpoint): string {
  const name = BREAKPOINTS.find((bp) => bp.id === breakpoint)?.name ?? breakpoint;
  return `부모 프레임 밖으로 나갔습니다. ${name}에서 잘리거나 겹쳐 보일 수 있습니다`;
}

/** While a component's original is shown, its 컴포넌트 panel comes first, whatever is selected. */
export function InspectorPanel() {
  const surface = useEditorStore((state) => state.surface);
  if (surface.kind !== 'component') return <SelectionInspector />;
  return (
    <div className={styles.surfaceStack}>
      <ComponentPanel key={surface.id} componentId={surface.id} />
      <SelectionInspector />
    </div>
  );
}

function SelectionInspector() {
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
      <div className={styles.panel}>
        <ExtractBar selected={selected} />
        <div className={styles.multi} data-testid="inspector-multi">
          <p className={styles.multiTitle}>{selected.length}개 선택됨</p>
          <p className={styles.hint}>여러 요소를 한 번에 고치는 기능은 아직 없습니다.</p>
        </div>
      </div>
    );
  }
  // Remounting per node: a value typed and not confirmed is confirmed to the old node on the way out.
  return <NodeInspector key={node.id} node={node} selected={selected} />;
}

/** 컴포넌트로 만들기 for the selection, or why it cannot be made now. */
function ExtractBar({ selected }: { selected: readonly NodeId[] }) {
  const allowed = useEditingAllowed();
  const reasonId = useId();
  const reason = useEditorStore((state) =>
    state.viewing !== null
      ? VIEWING_BLOCKED
      : extractBlockReason(state.doc, selected, state.getParent, allowed),
  );
  return (
    <div className={styles.extractBar}>
      <button
        type="button"
        className={styles.smallButton}
        disabled={reason !== null}
        title={reason ?? '선택한 요소를 컴포넌트로 만듭니다 (⌘⌥K)'}
        aria-describedby={reason !== null ? reasonId : undefined}
        onClick={() => extractDialogStore.getState().open(selected)}
      >
        컴포넌트로 만들기
      </button>
      {reason !== null && (
        <p id={reasonId} className={styles.hint} data-testid="extract-blocked">
          {reason}
        </p>
      )}
    </div>
  );
}

const NO_AXES: readonly VariantDef[] = [];

export const VARIANT_BLOCKS_STATES = '상태와 변형은 함께 고칠 수 없습니다';

function NodeInspector({ node, selected }: { node: CanvasNode; selected: readonly NodeId[] }) {
  const textId = useId();
  const dispatchOps = useEditorStore((state) => state.dispatch);
  const breakpoint = useEditorStore((state) => state.breakpoint);
  const interactionState = useEditorStore((state) => state.interactionState);
  /** The axes of the component whose original is shown (none on a page). */
  const axes = useEditorStore((state) =>
    state.surface.kind === 'component'
      ? (state.doc.components[state.surface.id]?.variants ?? NO_AXES)
      : NO_AXES,
  );
  const variantTarget = useEditorStore((state) => state.variantTarget);
  const variantWriteAxis = useEditorStore((state) => state.variantWriteAxis);
  const variant: VariantEdit | null =
    variantTarget !== null && variantWriteAxis !== null && axes.length > 0
      ? { variants: axes, choice: variantTarget, axis: variantWriteAxis }
      : null;
  /** Why the last style edit was refused (e.g. too many variant combinations on this node). */
  const [styleFailure, setStyleFailure] = useState<ErrorText | null>(null);
  // The refusal is about what the style section was editing: it goes when that changes.
  const editing = [
    JSON.stringify(variantTarget),
    variantWriteAxis,
    interactionState,
    selected.join(' '),
  ].join('|');
  const [failureFor, setFailureFor] = useState(editing);
  if (failureFor !== editing) {
    setFailureFor(editing);
    setStyleFailure(null);
  }
  const setInteractionState = useEditorStore((state) => state.setInteractionState);
  const locked = useEditorStore((state) =>
    isEffectivelyLocked(state.doc.nodes, state.getParent, node.id),
  );
  // A locked node shows no state tabs, so it edits and previews its base style.
  const styleState = locked ? null : interactionState;
  useEffect(() => {
    if (locked && interactionState !== null) setInteractionState(null);
  }, [locked, interactionState, setInteractionState]);
  const tokens = useEditorStore((state) => state.doc.tokens);
  const inFreeParent = useEditorStore(
    (state) =>
      parentLayoutAt(state.doc.nodes, state.getParent, node.id, state.breakpoint)?.mode === 'free',
  );
  const rects = useStore(canvasStore, (state) => state.rects);
  const outside = useEditorStore(
    (state) =>
      selected.length === 1 &&
      isOutsideFreeParent(state.doc.nodes, state.getParent, rects, node.id, state.breakpoint),
  );
  const palette = useStore(canvasStore, (state) => state.palette);
  const components = useEditorStore((state) => state.doc.components);
  const local = node.component?.source === 'local' ? components[node.component.id] : undefined;
  const dispatch = (op: Op) => {
    const result = dispatchOps(op);
    if (!result.ok) console.error('The property panel made an op the store refused:', result.error);
  };

  const component =
    node.component?.source === 'pack' ? `${node.component.pack}/${node.component.name}` : undefined;
  const styleDispatch = (op: Op) => {
    const result = dispatchOps(op);
    setStyleFailure(result.ok ? null : errorText(result.error, '스타일을 바꾸지 못했습니다'));
  };
  const styleSection = (
    <>
      {styleFailure !== null && (
        <div role="alert" className={styles.styleError} data-testid="style-error">
          {styleFailure.message}
          {styleFailure.detail !== undefined && (
            <span className={styles.hint}> {styleFailure.detail}</span>
          )}
        </div>
      )}
      <StyleSection
        node={node}
        breakpoint={breakpoint}
        state={styleState}
        variant={variant}
        inFreeParent={inFreeParent}
        tokens={tokens}
        dispatch={styleDispatch}
      />
    </>
  );
  const variantBar = axes.length > 0 && <VariantTargetBar axes={axes} />;

  return (
    <div className={styles.panel}>
      <ExtractBar selected={selected} />
      <header className={styles.head}>
        <p className={styles.nodeName} data-testid="inspector-node-label">
          {nodeLabel(node, components)}
        </p>
        <p className={styles.hint}>
          {KIND_LABEL[node.kind]}
          {component !== undefined && ` · ${component}`}
        </p>
        {outside && (
          <p role="status" className={styles.outsideWarning} data-testid="outside-parent-warning">
            {outsideParentText(breakpoint)}
          </p>
        )}
      </header>
      {styleState !== null && (
        <p className={styles.stateNote} data-testid="state-tab-note">
          상태 탭은 스타일에만 적용됩니다
        </p>
      )}
      {node.kind === 'instance' &&
        (local !== undefined ? (
          <LocalInstanceSection node={node} component={local} dispatch={dispatch} />
        ) : (
          <PropsSection node={node} manifest={findManifest(node, palette)} dispatch={dispatch} />
        ))}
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
      {variantBar}
      {locked ? (
        styleSection
      ) : (
        <StateTabs
          value={styleState}
          onChange={setInteractionState}
          blocked={
            variant !== null
              ? VARIANT_BLOCKS_STATES
              : breakpoint === 'desktop'
                ? null
                : '상태 스타일은 Desktop에서 고칩니다'
          }
        >
          {styleSection}
        </StateTabs>
      )}
    </div>
  );
}
