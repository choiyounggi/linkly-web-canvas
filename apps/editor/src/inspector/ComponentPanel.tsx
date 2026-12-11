// The 컴포넌트 panel, at the top of the property panel while a component's
// original is shown: its name, how many instances use it, the values it
// exposes (rename, 노출 해제), more values to expose, and 컴포넌트 삭제.
// Every change is one dispatch, so one ⌘Z undoes it; a refused one is shown
// as a sentence in the panel.
import type { ComponentDef, ComponentPropDef, NodeId, Op, PropField } from '@linkly/ir';
import { findInstances } from '@linkly/ir';
import { useId, useMemo, useState, type FocusEvent } from 'react';
import { useStore } from 'zustand';
import { canvasStore } from '../canvas/canvasStore';
import {
  exposeOp,
  moreExposeCandidates,
  overridesOf,
  renamePropOp,
  unexposeOp,
} from '../components/componentManage';
import {
  componentNameError,
  errorText,
  propNameError,
  targetLabel,
  type ErrorText,
} from '../components/componentModel';
import { CandidateRow } from '../components/ExtractComponentDialog';
import { UnexposeDialog } from '../components/UnexposeDialog';
import { useEditingAllowed } from '../shell/editingAllowed';
import { useEditorStore, useEditorStoreApi } from '../store';
import { CommitInput } from './CommitInput';
import type { Parsed } from './parse';
import { VariantSection } from './VariantSection';
import styles from './Inspector.module.css';

const checked = (error: string | null, value: string): Parsed<string> =>
  error === null ? { ok: true, value } : { ok: false, error };

export function ComponentPanel({ componentId }: { componentId: string }) {
  const editor = useEditorStoreApi();
  const component = useEditorStore((state) => state.doc.components[componentId]);
  const count = useEditorStore((state) => findInstances(state.doc, componentId).length);
  const allowed = useEditingAllowed();
  /** Why the last change was refused, and the id of the field it was typed in (null: a button). */
  const [failure, setFailure] = useState<{ text: ErrorText; source: string | null } | null>(null);
  const nameId = useId();
  if (component === undefined) return null;

  /**
   * Sends `op`; true when the store took it, otherwise the reason shows in
   * the panel until the next change that goes through or focus moves on.
   */
  const send: Send = (op, fallback, source = null) => {
    const result = editor.getState().dispatch(op);
    setFailure(result.ok ? null : { text: errorText(result.error, fallback), source });
    return result.ok;
  };

  // Focus arriving on another control clears the sentence; not focus leaving the field that
  // failed (its blur is what sent the change), and not focus coming back to it.
  const onFocus = (event: FocusEvent<HTMLElement>) => {
    const to = event.target.id;
    const from = event.relatedTarget instanceof HTMLElement ? event.relatedTarget.id : null;
    setFailure((current) =>
      current?.source != null && (current.source === to || current.source === from)
        ? current
        : null,
    );
  };

  return (
    <section
      className={`${styles.section} ${styles.componentPanel}`}
      aria-labelledby={`${nameId}-title`}
      data-testid="component-panel"
      onFocus={onFocus}
    >
      <h3 id={`${nameId}-title`} className={styles.sectionTitle}>
        컴포넌트
      </h3>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={nameId}>
          이름
        </label>
        <CommitInput
          id={nameId}
          value={component.name}
          target={component.id}
          parse={(name) =>
            checked(componentNameError(editor.getState().doc, name, componentId), name)
          }
          onCommit={(name) =>
            send(
              { t: 'setComponent', id: componentId, patch: { name } },
              '이름을 바꾸지 못했습니다',
              nameId,
            )
          }
        />
      </div>
      <p className={styles.hint} data-testid="component-panel-count">
        인스턴스 {count}곳
      </p>
      <ExposedList component={component} send={send} />
      <ExposeMore component={component} send={send} />
      <VariantSection component={component} />
      <div className={styles.actionRow}>
        <button
          type="button"
          className={styles.smallButton}
          disabled={count > 0 || !allowed}
          title={count > 0 ? `인스턴스 ${count}곳에서 쓰는 중입니다` : '이 컴포넌트를 지웁니다'}
          onClick={() =>
            send({ t: 'removeComponent', id: componentId }, '컴포넌트를 지우지 못했습니다')
          }
        >
          컴포넌트 삭제
        </button>
      </div>
      {failure !== null && (
        <div role="alert" className={styles.error} data-testid="component-panel-error">
          {failure.text.message}
          {failure.text.detail !== undefined && (
            <span className={styles.hint}> {failure.text.detail}</span>
          )}
        </div>
      )}
    </section>
  );
}

/** `source`: the id of the field the change was typed in, which keeps its text when refused. */
type Send = (op: Op, fallback: string, source?: string | null) => boolean;

/** One row per exposed value, in the component's order. */
function ExposedList({ component, send }: { component: ComponentDef; send: Send }) {
  const editor = useEditorStoreApi();
  const allowed = useEditingAllowed();
  /** The prop whose 노출 해제 waits for confirmation. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const doc = useEditorStore((state) => state.doc);
  const overrides = useMemo(
    () => (confirming === null ? [] : overridesOf(doc, component.id, confirming)),
    [doc, component.id, confirming],
  );

  // A project (re)loading under the dialog: its op would land in the document being replaced.
  if (!allowed && confirming !== null) setConfirming(null);

  const unexpose = (name: string) => {
    if (overridesOf(editor.getState().doc, component.id, name).length > 0) {
      setConfirming(name);
      return;
    }
    send(unexposeOp(component, name), '노출을 해제하지 못했습니다');
  };

  if (component.props.length === 0) {
    return <p className={styles.hint}>밖에서 바꿀 수 있는 값이 없습니다</p>;
  }
  return (
    <>
      <ul className={styles.exposedList} aria-label="밖에서 바꿀 수 있는 값">
        {component.props.map((def) => (
          <ExposedRow
            key={`${def.target.node}:${def.target.field}`}
            component={component}
            def={def}
            disabled={!allowed}
            send={send}
            onUnexpose={() => unexpose(def.name)}
          />
        ))}
      </ul>
      {confirming !== null && component.props.some((prop) => prop.name === confirming) && (
        <UnexposeDialog
          propName={confirming}
          overrides={overrides}
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            setConfirming(null);
            send(unexposeOp(component, confirming), '노출을 해제하지 못했습니다');
          }}
        />
      )}
    </>
  );
}

function ExposedRow({
  component,
  def,
  disabled,
  send,
  onUnexpose,
}: {
  component: ComponentDef;
  def: ComponentPropDef;
  disabled: boolean;
  send: Send;
  onUnexpose: () => void;
}) {
  const id = useId();
  const editor = useEditorStoreApi();
  const palette = useStore(canvasStore, (state) => state.palette);
  const label = useEditorStore((state) => targetLabel(state.doc, def.target, palette));
  const others = component.props.filter((prop) => prop !== def).map((prop) => prop.name);
  return (
    <li className={styles.exposedRow} data-testid="component-prop" data-prop={def.name}>
      <label className={styles.exposedTarget} htmlFor={id}>
        {label}
      </label>
      <div className={styles.valueRow}>
        <CommitInput
          id={id}
          value={def.name}
          target={def.name}
          parse={(name) => checked(propNameError(name, others), name)}
          onCommit={(name) =>
            send(
              renamePropOp(editor.getState().doc, component, def.name, name),
              '이름을 바꾸지 못했습니다',
              id,
            )
          }
        />
        <button
          type="button"
          className={styles.smallButton}
          disabled={disabled}
          aria-label={`${def.name} 노출 해제`}
          onClick={onUnexpose}
        >
          노출 해제
        </button>
      </div>
    </li>
  );
}

/** 값 노출하기: the values of the tree not exposed yet, checked and named as in the dialog. */
function ExposeMore({ component, send }: { component: ComponentDef; send: Send }) {
  const allowed = useEditingAllowed();
  const doc = useEditorStore((state) => state.doc);
  const palette = useStore(canvasStore, (state) => state.palette);
  const candidates = useMemo(
    () => moreExposeCandidates(doc, component, palette),
    [doc, component, palette],
  );
  const key = (c: { node: NodeId; field: PropField }) => `${c.node}:${c.field}`;
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [names, setNames] = useState<Readonly<Record<string, string>>>({});
  const headingId = useId();

  const picked = candidates.flatMap((candidate) =>
    chosen.has(key(candidate))
      ? [{ candidate, name: names[key(candidate)] ?? candidate.defaultName }]
      : [],
  );
  const taken = component.props.map((prop) => prop.name);
  const errors = new Map<string, string>();
  for (const entry of picked) {
    const others = [
      ...taken,
      ...picked.filter((other) => other !== entry).map((other) => other.name),
    ];
    const error = propNameError(entry.name, others);
    if (error !== null) errors.set(key(entry.candidate), error);
  }
  const canAdd = allowed && picked.length > 0 && errors.size === 0;

  const add = () => {
    if (!canAdd) return;
    const added = picked.map(({ candidate, name }) => ({
      name,
      target: { node: candidate.node, field: candidate.field },
    }));
    if (send(exposeOp(component, added), '값을 노출하지 못했습니다')) {
      setChosen(new Set());
      setNames({});
    }
  };

  return (
    <div className={styles.exposeMore} role="group" aria-labelledby={headingId}>
      <p id={headingId} className={styles.label}>
        값 노출하기
      </p>
      {candidates.length === 0 ? (
        <p className={styles.hint} data-testid="component-no-candidates">
          더 노출할 값이 없습니다
        </p>
      ) : (
        <>
          <ul className={styles.candidateList}>
            {candidates.map((candidate) => {
              const k = key(candidate);
              return (
                <CandidateRow
                  key={k}
                  label={candidate.label}
                  preview={candidate.preview}
                  checked={chosen.has(k)}
                  propName={names[k] ?? candidate.defaultName}
                  error={errors.get(k) ?? null}
                  onCheck={(on) => {
                    const next = new Set(chosen);
                    if (on) next.add(k);
                    else next.delete(k);
                    setChosen(next);
                  }}
                  onRename={(value) => setNames({ ...names, [k]: value })}
                />
              );
            })}
          </ul>
          <div className={styles.actionRow}>
            <button type="button" className={styles.smallButton} disabled={!canAdd} onClick={add}>
              추가
            </button>
          </div>
        </>
      )}
    </div>
  );
}
