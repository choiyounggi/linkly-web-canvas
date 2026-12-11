// The 변형 part of the component panel: one row per axis (its name, its
// options with rename and 빼기, 옵션 추가, the default, 축 빼기) and 축 추가.
// Every change is one dispatch, so one ⌘Z undoes it with the styles and
// instance values it moved or erased. A refused change shows its sentence
// under the field it came from, which keeps what was typed.
import type { ComponentDef, Op, VariantDef } from '@linkly/ir';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { ConfirmListDialog } from '../components/ConfirmListDialog';
import type { ErrorText } from '../components/componentModel';
import { REQUIRED_ERROR } from './parse';
import {
  addAxisOp,
  addOptionOp,
  MAX_AXES,
  MAX_OPTIONS,
  MIN_OPTIONS,
  removeAxisOp,
  removeOptionOp,
  renameVariantOp,
  setDefaultOp,
  variantErrorText,
  variantRemoval,
} from '../components/variantManage';
import { useEditingAllowed } from '../shell/editingAllowed';
import { useEditorStore, useEditorStoreApi } from '../store';
import { CommitInput } from './CommitInput';
import type { Parsed } from './parse';
import styles from './Inspector.module.css';

/** Sends the op `build` makes; true when the store took it. `source`: where a refusal shows. */
type Send = (build: () => Op, source: string, fallback: string) => boolean;

/** The refusal sentence of control `source`, if the last change from it was refused. */
type AlertFor = (source: string) => ReactNode;

const required = (text: string): Parsed<string> =>
  text === '' ? { ok: false, error: REQUIRED_ERROR } : { ok: true, value: text };

/** Removing an axis (no option) or one option, waiting for confirmation. */
interface Removal {
  axis: string;
  option?: string;
}

export function VariantSection({ component }: { component: ComponentDef }) {
  const editor = useEditorStoreApi();
  const allowed = useEditingAllowed();
  const baseId = useId();
  const headingId = `${baseId}-title`;
  /** Why the last change was refused, and the id of the control it came from. */
  const [failure, setFailure] = useState<{ text: ErrorText; source: string } | null>(null);
  const [confirming, setConfirming] = useState<Removal | null>(null);
  const doc = useEditorStore((state) => state.doc);
  const removal = useMemo(
    () =>
      confirming === null
        ? null
        : variantRemoval(doc, component, confirming.axis, confirming.option),
    [doc, component, confirming],
  );
  // A project (re)loading under the dialog: its op would land in the document being replaced.
  if (!allowed && confirming !== null) setConfirming(null);

  const current = () => currentComponent(editor, component.id);

  const send: Send = (build, source, fallback) => {
    let result;
    try {
      result = editor.getState().dispatch(build());
    } catch (error) {
      // planRenameVariant throws what the op would refuse.
      setFailure({ text: variantErrorText(error, fallback), source });
      return false;
    }
    setFailure(result.ok ? null : { text: variantErrorText(result.error, fallback), source });
    return result.ok;
  };

  const removeOp = (target: Removal) => () =>
    target.option === undefined
      ? removeAxisOp(current(), target.axis)
      : removeOptionOp(current(), target.axis, target.option);

  /** Removes at once when nothing would be erased or change, else asks first. */
  const remove = (target: Removal, source: string) => {
    const erased = variantRemoval(editor.getState().doc, current(), target.axis, target.option);
    if (
      erased.styles === 0 &&
      erased.instances.length === 0 &&
      erased.defaultChange === undefined
    ) {
      send(removeOp(target), source, '변형을 빼지 못했습니다');
    } else {
      setConfirming(target);
    }
  };

  // Focus arriving on another control clears the sentence; not focus leaving the control
  // that failed (its blur is what sent the change), and not focus coming back to it.
  const onFocus = (event: FocusEvent<HTMLElement>) => {
    const to = event.target.id;
    const from = event.relatedTarget instanceof HTMLElement ? event.relatedTarget.id : null;
    setFailure((now) => (now !== null && (now.source === to || now.source === from) ? now : null));
  };

  const alertFor: AlertFor = (source) =>
    failure?.source === source ? (
      <div role="alert" className={styles.error} data-testid="variant-error">
        {failure.text.message}
        {failure.text.detail !== undefined && (
          <span className={styles.hint}> {failure.text.detail}</span>
        )}
      </div>
    ) : null;

  // A rename remounts its row or option (they are keyed by name): the field
  // that was focused when it committed gets the focus back under its new id.
  const refocus = useRef<string | null>(null);
  useEffect(() => {
    const id = refocus.current;
    if (id === null) return;
    refocus.current = null;
    document.getElementById(id)?.focus();
  });
  const headingRef = useRef<HTMLParagraphElement>(null);

  const axes = component.variants ?? [];
  return (
    <div
      className={styles.exposeMore}
      role="group"
      aria-labelledby={headingId}
      data-testid="variant-section"
      onFocus={onFocus}
    >
      {/* Focusable from code only: where focus goes once a removal it confirmed takes its button away. */}
      <p id={headingId} ref={headingRef} className={styles.label} tabIndex={-1}>
        변형
      </p>
      {axes.length === 0 ? (
        <p className={styles.hint} data-testid="variant-empty">
          변형이 없습니다
        </p>
      ) : (
        <ul className={styles.exposedList} aria-label="변형 축">
          {axes.map((axis) => (
            // By name: removing another axis leaves this row, and what is typed in it, alone.
            <AxisRow
              key={axis.name}
              baseId={baseId}
              componentId={component.id}
              axis={axis}
              disabled={!allowed}
              send={send}
              onRenamed={(id) => {
                refocus.current = id;
              }}
              alertFor={alertFor}
              onRemove={(option, source) =>
                remove(
                  option === undefined ? { axis: axis.name } : { axis: axis.name, option },
                  source,
                )
              }
            />
          ))}
        </ul>
      )}
      <AddAxis
        baseId={`${baseId}-add`}
        count={axes.length}
        disabled={!allowed}
        send={(names, source) =>
          send(
            () => addAxisOp(current(), names[0], names.slice(1)),
            source,
            '축을 추가하지 못했습니다',
          )
        }
        alertFor={alertFor}
      />
      {confirming !== null && removal !== null && (
        <ConfirmListDialog
          testId="variant-remove"
          title={
            confirming.option === undefined
              ? `${confirming.axis} 축 빼기`
              : `${confirming.axis} 옵션 ${confirming.option} 빼기`
          }
          message={`변형 스타일 ${removal.styles}개와 인스턴스 ${removal.instances.length}곳의 선택이 지워집니다`}
          {...(removal.defaultChange !== undefined && {
            detail: `기본값이 ${removal.defaultChange.to}(으)로 바뀌어, 값을 고르지 않은 인스턴스 ${removal.defaultChange.instances}곳의 모습이 바뀔 수 있습니다`,
          })}
          items={removal.instances}
          confirmLabel="빼기"
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            setConfirming(null);
            send(removeOp(confirming), headingId, '변형을 빼지 못했습니다');
            // The button that asked may be gone with what it removed.
            headingRef.current?.focus();
          }}
        />
      )}
      {alertFor(headingId)}
    </div>
  );
}

function AxisRow({
  baseId,
  componentId,
  axis,
  disabled,
  send,
  onRenamed,
  alertFor,
  onRemove,
}: {
  /** The section's id: the row's ids add its axis name (names are letters and digits). */
  baseId: string;
  componentId: string;
  axis: VariantDef;
  disabled: boolean;
  send: Send;
  /** A rename confirmed with the focus in its field: the id that field has under the new name. */
  onRenamed: (id: string) => void;
  alertFor: AlertFor;
  /** No option: the whole axis. `source`: the id of the button. */
  onRemove: (option: string | undefined, source: string) => void;
}) {
  const editor = useEditorStoreApi();
  const rowId = (name: string) => `${baseId}-axis-${name}`;
  const optionIdOf = (option: string) => `${rowId(axis.name)}-option-${option}`;
  const nameId = `${rowId(axis.name)}-name`;
  const defaultId = `${rowId(axis.name)}-default`;
  const removeId = `${rowId(axis.name)}-remove`;
  const minimal = axis.options.length <= MIN_OPTIONS;
  /** Sends a rename from field `source`; the focus follows it when it was confirmed in place (Enter). */
  const rename = (source: string, build: () => Op, renamedId: string, fallback: string) => {
    const focused = document.activeElement?.id === source;
    const sent = send(build, source, fallback);
    if (sent && focused) onRenamed(renamedId);
    // false keeps a refused name in the field.
    return sent;
  };
  return (
    <li className={styles.variantAxis} data-testid="variant-axis" data-axis={axis.name}>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={nameId}>
          축 이름
        </label>
        <CommitInput
          id={nameId}
          value={axis.name}
          target={axis.name}
          parse={required}
          onCommit={(to) =>
            rename(
              nameId,
              () => renameVariantOp(editor.getState().doc, componentId, { axis: axis.name, to }),
              `${rowId(to)}-name`,
              '축 이름을 바꾸지 못했습니다',
            )
          }
        />
        {alertFor(nameId)}
      </div>
      <ul className={styles.optionList} aria-label={`${axis.name} 옵션`}>
        {axis.options.map((option) => {
          const optionId = optionIdOf(option);
          const removeOptionId = `${optionId}-remove`;
          return (
            // By name, as the axis rows are.
            <li
              key={option}
              className={styles.optionRow}
              data-testid="variant-option"
              data-option={option}
            >
              <label className={styles.visuallyHidden} htmlFor={optionId}>
                {`${axis.name} 옵션 ${option} 이름`}
              </label>
              <div className={styles.valueRow}>
                <CommitInput
                  id={optionId}
                  value={option}
                  target={`${axis.name}:${option}`}
                  parse={required}
                  onCommit={(to) =>
                    rename(
                      optionId,
                      () =>
                        renameVariantOp(editor.getState().doc, componentId, {
                          axis: axis.name,
                          option,
                          to,
                        }),
                      optionIdOf(to),
                      '옵션 이름을 바꾸지 못했습니다',
                    )
                  }
                />
                <button
                  id={removeOptionId}
                  type="button"
                  className={styles.smallButton}
                  disabled={disabled || minimal}
                  title={minimal ? '옵션은 2개 이상이어야 합니다' : `옵션 ${option}을 뺍니다`}
                  aria-label={`${axis.name} 옵션 ${option} 빼기`}
                  onClick={() => onRemove(option, removeOptionId)}
                >
                  빼기
                </button>
              </div>
              {alertFor(optionId)}
              {alertFor(removeOptionId)}
            </li>
          );
        })}
      </ul>
      <AddOption
        id={`${rowId(axis.name)}-new-option`}
        axis={axis}
        disabled={disabled}
        send={(option, source) =>
          send(
            () => addOptionOp(currentComponent(editor, componentId), axis.name, option),
            source,
            '옵션을 추가하지 못했습니다',
          )
        }
        alertFor={alertFor}
      />
      <div className={styles.field}>
        <label className={styles.label} htmlFor={defaultId}>
          기본값
        </label>
        <select
          id={defaultId}
          className={styles.input}
          value={axis.default}
          disabled={disabled}
          onChange={(event) => {
            const option = event.target.value;
            send(
              () => setDefaultOp(currentComponent(editor, componentId), axis.name, option),
              defaultId,
              '기본값을 바꾸지 못했습니다',
            );
          }}
        >
          {axis.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
        {alertFor(defaultId)}
      </div>
      <div className={styles.actionRow}>
        <button
          id={removeId}
          type="button"
          className={styles.smallButton}
          disabled={disabled}
          aria-label={`${axis.name} 축 빼기`}
          onClick={() => onRemove(undefined, removeId)}
        >
          축 빼기
        </button>
      </div>
      {alertFor(removeId)}
    </li>
  );
}

/** The component as the store has it now: a handler may run after other changes to it. */
const currentComponent = (
  editor: ReturnType<typeof useEditorStoreApi>,
  id: string,
): ComponentDef => {
  const component = editor.getState().doc.components[id];
  if (component === undefined) throw new Error(`component ${id} is gone`);
  return component;
};

/** Enter in a field of an add row adds, without the editor's keys seeing it. */
const onEnter = (add: () => void) => (event: KeyboardEvent<HTMLInputElement>) => {
  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
  event.preventDefault();
  add();
};

function AddOption({
  id,
  axis,
  disabled,
  send,
  alertFor,
}: {
  id: string;
  axis: VariantDef;
  disabled: boolean;
  send: (option: string, source: string) => boolean;
  alertFor: AlertFor;
}) {
  const [name, setName] = useState('');
  const full = axis.options.length >= MAX_OPTIONS;
  const buttonId = `${id}-button`;
  const add = () => {
    if (disabled || full || name === '') return;
    // A refused name stays in the field to be fixed.
    if (send(name, id)) setName('');
  };
  return (
    <div className={styles.field}>
      <label className={styles.visuallyHidden} htmlFor={id}>
        {`${axis.name} 새 옵션 이름`}
      </label>
      <div className={styles.valueRow}>
        <input
          id={id}
          type="text"
          className={styles.input}
          placeholder="새 옵션"
          value={name}
          disabled={disabled || full}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={onEnter(add)}
        />
        <button
          id={buttonId}
          type="button"
          className={styles.smallButton}
          disabled={disabled || full || name === ''}
          title={full ? `옵션은 ${MAX_OPTIONS}개까지입니다` : `${axis.name}에 옵션을 추가합니다`}
          aria-label={`${axis.name} 옵션 추가`}
          onClick={add}
        >
          옵션 추가
        </button>
      </div>
      {alertFor(id)}
    </div>
  );
}

function AddAxis({
  baseId,
  count,
  disabled,
  send,
  alertFor,
}: {
  baseId: string;
  count: number;
  disabled: boolean;
  /** [axis name, first option, second option]. */
  send: (names: [string, string, string], source: string) => boolean;
  alertFor: AlertFor;
}) {
  const [names, setNames] = useState<[string, string, string]>(['', '', '']);
  const full = count >= MAX_AXES;
  const ready = !disabled && !full && names.every((name) => name !== '');
  const buttonId = `${baseId}-button`;
  const add = () => {
    if (!ready) return;
    if (send(names, buttonId)) setNames(['', '', '']);
  };
  const LABELS = ['새 축 이름', '옵션 1', '옵션 2'] as const;
  return (
    <div className={styles.variantAdd} role="group" aria-label="축 추가">
      <div className={styles.variantAddFields}>
        {LABELS.map((label, index) => (
          <div key={label} className={styles.field}>
            <label className={styles.label} htmlFor={`${baseId}-${index}`}>
              {label}
            </label>
            <input
              id={`${baseId}-${index}`}
              type="text"
              className={styles.input}
              value={names[index]}
              disabled={disabled || full}
              onChange={(event) => {
                const next: [string, string, string] = [...names];
                next[index] = event.target.value;
                setNames(next);
              }}
              onKeyDown={onEnter(add)}
            />
          </div>
        ))}
      </div>
      <div className={styles.actionRow}>
        <button
          id={buttonId}
          type="button"
          className={styles.smallButton}
          disabled={!ready}
          title={
            full
              ? `축은 ${MAX_AXES}개까지입니다`
              : '이름과 옵션 2개로 축을 추가합니다(기본값은 첫 옵션)'
          }
          onClick={add}
        >
          축 추가
        </button>
      </div>
      {alertFor(buttonId)}
    </div>
  );
}
