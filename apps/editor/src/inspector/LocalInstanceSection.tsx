// The 컴포넌트 section of a local component's instance: which component, how
// many instances it has, one field per exposed prop (the override, or the
// component's own value), 기본값으로 for an override, and 분리.
import type {
  CanvasDocument,
  CanvasNode,
  ComponentDef,
  ComponentPropDef,
  Op,
  StyleKey,
  VariantDef,
} from '@linkly/ir';
import { findInstances, isVariantValue } from '@linkly/ir';
import { useId } from 'react';
import { useStore } from 'zustand';
import { canvasStore } from '../canvas/canvasStore';
import { detachErrorStore, detachInstance } from '../components/componentActions';
import { detachBlockReason } from '../components/componentModel';
import { isEffectivelyLocked } from '../model/nodeModel';
import { selectionStore } from '../selection/selectionStore';
import { useEditingAllowed, VIEWING_BLOCKED } from '../shell/editingAllowed';
import { useEditorStore, useEditorStoreApi } from '../store';
import { CommitInput } from './CommitInput';
import { Field, ValueField } from './fields';
import { parseColor, parseText, sameValue } from './parse';
import { findManifest, isValueSpec, PackValueField } from './PropsSection';
import styles from './Inspector.module.css';

/** The value `def` reads from the component tree: its default for every instance. */
function componentValue(doc: CanvasDocument, def: ComponentPropDef): unknown {
  const node = doc.nodes[def.target.node];
  if (node === undefined) return undefined;
  const { field } = def.target;
  if (field === 'text') return node.text;
  if (field.startsWith('style.')) return node.style[field.slice(6) as StyleKey];
  return node.props[field.slice(6)];
}

export function LocalInstanceSection({
  node,
  component,
  dispatch,
}: {
  node: CanvasNode;
  component: ComponentDef;
  dispatch: (op: Op) => void;
}) {
  const editor = useEditorStoreApi();
  const count = useEditorStore((state) => findInstances(state.doc, component.id).length);
  return (
    <section className={styles.section} aria-labelledby="inspector-props-title">
      <h3 id="inspector-props-title" className={styles.sectionTitle}>
        컴포넌트
      </h3>
      <div className={styles.componentHead}>
        <p className={styles.componentName} data-testid="inspector-component-name">
          {component.name}
        </p>
        <p className={styles.hint} data-testid="inspector-instance-count">
          인스턴스 {count}곳
        </p>
        {/* Not blocked by a lock: the lock is on this instance, not on the component. */}
        <button
          type="button"
          className={styles.smallButton}
          title="이 컴포넌트의 원본을 편집합니다"
          onClick={() => editor.getState().setSurface({ kind: 'component', id: component.id })}
        >
          원본 편집
        </button>
      </div>
      {(component.variants ?? []).length > 0 && (
        <div
          className={styles.field}
          role="group"
          aria-label="변형"
          data-testid="instance-variants"
        >
          {(component.variants ?? []).map((axis) => (
            <VariantValueField key={axis.name} node={node} axis={axis} dispatch={dispatch} />
          ))}
        </div>
      )}
      {component.props.length === 0 ? (
        <p className={styles.hint}>밖에서 바꿀 수 있는 값이 없습니다</p>
      ) : (
        component.props.map((def) => (
          <OverrideField key={def.name} node={node} def={def} dispatch={dispatch} />
        ))
      )}
      <DetachButton node={node} />
    </section>
  );
}

/**
 * The option this instance uses on `axis`: 기본(<default>) when it has no
 * value of its own (choosing it removes the value), else the value.
 */
function VariantValueField({
  node,
  axis,
  dispatch,
}: {
  node: CanvasNode;
  axis: VariantDef;
  dispatch: (op: Op) => void;
}) {
  const id = useId();
  const allowed = useEditingAllowed();
  const locked = useEditorStore((state) =>
    isEffectivelyLocked(state.doc.nodes, state.getParent, node.id),
  );
  const value = Object.hasOwn(node.props, axis.name) ? node.props[axis.name] : undefined;
  const current = isVariantValue(axis, value) ? value : '';
  return (
    <Field field={`variant.${axis.name}`} label={axis.name} htmlFor={id}>
      <select
        id={id}
        className={styles.input}
        value={current}
        disabled={!allowed || locked}
        title={locked ? '잠긴 인스턴스입니다' : undefined}
        onChange={(event) => {
          const option = event.target.value;
          dispatch({
            t: 'setProps',
            id: node.id,
            patch: { [axis.name]: option === '' ? null : option },
          });
        }}
      >
        <option value="">{`기본(${axis.default})`}</option>
        {axis.options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </Field>
  );
}

function OverrideField({
  node,
  def,
  dispatch,
}: {
  node: CanvasNode;
  def: ComponentPropDef;
  dispatch: (op: Op) => void;
}) {
  const id = useId();
  const base = useEditorStore((state) => componentValue(state.doc, def));
  const target = useEditorStore((state) => state.doc.nodes[def.target.node]);
  const tokens = useEditorStore((state) => state.doc.tokens);
  const palette = useStore(canvasStore, (state) => state.palette);
  const overridden = Object.hasOwn(node.props, def.name);
  const current = overridden ? node.props[def.name] : base;
  const set = (value: unknown) => {
    if (!sameValue(value, current)) {
      dispatch({ t: 'setProps', id: node.id, patch: { [def.name]: value } });
    }
  };
  const clear = () => dispatch({ t: 'setProps', id: node.id, patch: { [def.name]: null } });
  // 기본값으로 shows only on an overridden field, like a breakpoint override.
  const reset = overridden ? { overridden, onReset: clear } : { overridden };
  const field = `props.${def.name}`;
  const { field: targetField } = def.target;

  if (targetField === 'text') {
    return (
      <Field field={field} label={def.name} htmlFor={id} {...reset}>
        <CommitInput
          id={id}
          value={typeof current === 'string' ? current : ''}
          parse={parseText}
          multiline
          onCommit={set}
        />
      </Field>
    );
  }
  if (targetField === 'style.background' || targetField === 'style.color') {
    return (
      <ValueField
        field={field}
        label={def.name}
        value={current}
        parse={parseColor}
        tokens={tokens}
        // An empty field removes the override rather than writing "no color" into it.
        onChange={(value) => {
          if (value !== null) set(value);
          else if (overridden) clear();
        }}
        {...reset}
      />
    );
  }
  const manifest = target === undefined ? null : findManifest(target, palette);
  const spec =
    manifest?.state === 'found' && targetField.startsWith('props.')
      ? manifest.entry.props[targetField.slice(6)]
      : undefined;
  if (spec !== undefined && isValueSpec(spec)) {
    return (
      <PackValueField
        field={field}
        label={def.name}
        spec={spec}
        current={current}
        onSet={set}
        {...reset}
      />
    );
  }
  // A value this panel has no editor for (another style key, a prop of an unknown component).
  return (
    <Field field={field} label={def.name} {...reset}>
      <p className={styles.hint}>여기서 고칠 수 없는 값입니다 ({targetField})</p>
    </Field>
  );
}

function DetachButton({ node }: { node: CanvasNode }) {
  const editor = useEditorStoreApi();
  const allowed = useEditingAllowed();
  const reasonId = useId();
  const reason = useEditorStore((state) =>
    state.viewing !== null
      ? VIEWING_BLOCKED
      : detachBlockReason(state.doc, node.id, state.getParent, allowed),
  );
  // Shared with ⌘⌥B: a failure from either path shows here.
  const failure = useStore(detachErrorStore, (state) => state.errors[node.id]);
  return (
    <div className={styles.actionRow}>
      <button
        type="button"
        className={styles.smallButton}
        disabled={reason !== null}
        title={reason ?? '인스턴스를 일반 요소로 바꿉니다 (⌘⌥B)'}
        aria-describedby={reason !== null ? reasonId : undefined}
        onClick={() => detachInstance(editor, selectionStore, node.id)}
      >
        분리
      </button>
      {reason !== null && (
        <p id={reasonId} className={styles.hint}>
          {reason}
        </p>
      )}
      {failure !== undefined && (
        <div role="alert" className={styles.error}>
          {failure.message}
          {failure.detail !== undefined && <span className={styles.hint}> {failure.detail}</span>}
        </div>
      )}
    </div>
  );
}
