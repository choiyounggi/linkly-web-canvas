// The 토큰 tab: every design token by group, each row opening to edit its
// name, kind and value. Every change is one op (one undo step). A token in
// use is never deleted: the dialog lists where it is used instead, and a
// row there takes you to that node.
import { tokenUsageCounts, type Op, type TokenValue } from '@linkly/ir';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { ConfirmListDialog } from '../components/ConfirmListDialog';
import { tokenErrorText, type ErrorText } from '../components/componentModel';
import { CommitInput } from '../inspector/CommitInput';
import { sameValue, type Parsed } from '../inspector/parse';
import fieldStyles from '../inspector/Inspector.module.css';
import { selectionStore } from '../selection/selectionStore';
import { useEditingAllowed } from '../shell/editingAllowed';
import { useEditorStore, useEditorStoreApi } from '../store';
import {
  convertToken,
  groupTokens,
  kindOf,
  parseTokenValue,
  TOKEN_GROUPS,
  TOKEN_KIND_OPTIONS,
  tokenInputText,
  tokenNameError,
  tokenUsageLines,
  tokenValueText,
  type TokenGroupId,
  type TokenKindChoice,
  type TokenUsageLine,
} from './tokenModel';
import styles from './TokenPanel.module.css';

const FAILED = '토큰을 바꾸지 못했습니다';
export const GO_TO_FAILED = '그 위치로 이동할 수 없습니다';

/** `#rgb` / `#rrggbb` / `#rrggbbaa` as the `#rrggbb` a color input takes; black for anything else. */
function colorInputValue(value: string): string {
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
  if (/^#[0-9a-f]{8}$/i.test(value)) return value.slice(0, 7).toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(value)) {
    return `#${[...value.slice(1)].map((c) => c + c).join('')}`.toLowerCase();
  }
  return '#000000';
}

/**
 * `visible`: false while its tab is hidden. The panel then stops following
 * the document (no re-render, no counting on each edit) and keeps showing the
 * last document it drew, so an open row or a half-typed new token survives a
 * tab switch.
 */
export function TokenPanel({ visible = true }: { visible?: boolean }) {
  const live = useEditorStore((state) => (visible ? state.doc : null));
  /** The document drawn while hidden: the last one seen while visible. */
  const [shown, setShown] = useState(live);
  if (live !== null && live !== shown) setShown(live);
  const doc = live ?? shown;
  const dispatch = useEditorStore((state) => state.dispatch);
  const editor = useEditorStoreApi();
  const editable = useEditingAllowed();
  /** The group the add form was opened for; null: the form is closed. */
  const [adding, setAdding] = useState<TokenGroupId | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  /** The token whose delete was refused: the dialog lists where it is used. */
  const [blocked, setBlocked] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ name: string; text: ErrorText } | null>(null);
  /** Shown when a usage row could not take you to its node. */
  const [goToFailed, setGoToFailed] = useState(false);

  // One pass over the document for every count; the lines only for the dialog.
  const counts = useMemo(
    () => (doc === null ? new Map<string, number>() : tokenUsageCounts(doc)),
    [doc],
  );
  const blockedLines = useMemo(
    () => (doc === null || blocked === null ? [] : tokenUsageLines(doc, blocked)),
    [doc, blocked],
  );

  // First shown hidden: nothing drawn yet, so nothing to keep.
  if (doc === null) return null;
  const groups = groupTokens(doc.tokens);

  /** Sends `op`; on refusal shows why under token `name` and returns false. */
  const run = (name: string, op: Op, label: string): boolean => {
    const result = dispatch(op, { label });
    setFailure(result.ok ? null : { name, text: tokenErrorText(result.error, FAILED) });
    return result.ok;
  };

  const remove = (name: string) => {
    setGoToFailed(false);
    if ((counts.get(name) ?? 0) > 0) setBlocked(name);
    else run(name, { t: 'setToken', name, value: null }, '토큰 삭제');
  };

  const goTo = (line: TokenUsageLine) => {
    setBlocked(null);
    // setSurface refuses during a transaction or when the component is gone.
    const moved = editor.getState().setSurface(line.surface);
    if (moved) selectionStore.getState().select([line.nodeId], 'replace');
    setGoToFailed(!moved);
  };

  return (
    <div className={styles.panel} data-testid="token-panel">
      <div className={styles.head}>
        <h2 className={styles.title}>토큰</h2>
        <button
          type="button"
          className={fieldStyles.smallButton}
          disabled={!editable || adding !== null}
          onClick={() => setAdding('color')}
        >
          토큰 추가
        </button>
      </div>
      {goToFailed && (
        <p role="alert" className={fieldStyles.error} data-testid="token-goto-failed">
          {GO_TO_FAILED}
        </p>
      )}
      {adding !== null && (
        <AddTokenForm
          initialGroup={adding}
          onAdd={(name, value) => {
            const result = dispatch({ t: 'setToken', name, value }, { label: '토큰 추가' });
            if (!result.ok) return tokenErrorText(result.error, FAILED).message;
            setAdding(null);
            setOpen(name);
            return null;
          }}
          onCancel={() => setAdding(null)}
        />
      )}
      {groups.length === 0 && adding === null && (
        <div className={styles.empty} data-testid="tokens-empty">
          <p className={styles.emptyTitle}>토큰이 없습니다</p>
          <p className={styles.hint}>
            색·간격·글꼴을 토큰으로 만들어 두면 여러 곳에서 같은 값을 씁니다.
          </p>
          <button
            type="button"
            className={fieldStyles.smallButton}
            disabled={!editable}
            onClick={() => setAdding('color')}
          >
            토큰 추가
          </button>
        </div>
      )}
      {groups.map(({ group, names }) => (
        <section
          key={group.id}
          className={styles.group}
          aria-label={group.label}
          data-testid="token-group"
          data-group={group.id}
        >
          <h3 className={styles.groupTitle}>
            {group.label} <span className={styles.groupCount}>{names.length}</span>
          </h3>
          <ul className={styles.list}>
            {names.map((name) => (
              <TokenRow
                key={name}
                name={name}
                token={doc.tokens[name] as TokenValue}
                uses={counts.get(name) ?? 0}
                expanded={open === name}
                onToggle={() => setOpen(open === name ? null : name)}
                failure={failure?.name === name ? failure.text : null}
                onRename={(to) => {
                  const ok = run(name, { t: 'renameToken', from: name, to }, '토큰 이름 바꾸기');
                  if (ok) setOpen(to);
                  return ok;
                }}
                onSet={(value) => run(name, { t: 'setToken', name, value }, '토큰 값 바꾸기')}
                onDelete={() => remove(name)}
              />
            ))}
          </ul>
        </section>
      ))}
      {blocked !== null && (
        <ConfirmListDialog
          testId="token-delete"
          title={`${blocked} 토큰을 지울 수 없습니다`}
          message={`이 토큰을 ${blockedLines.length}곳에서 쓰는 중이라 지울 수 없습니다`}
          detail="줄을 누르면 그 요소로 갑니다. 다른 값으로 바꾼 뒤 지우세요."
          items={blockedLines.map((line) => ({
            id: line.id,
            place: line.place,
            layer: line.layer,
            value: line.field,
          }))}
          onCancel={() => setBlocked(null)}
          onItemClick={(id) => {
            const line = blockedLines.find((candidate) => candidate.id === id);
            if (line !== undefined) goTo(line);
          }}
        />
      )}
    </div>
  );
}

function TokenRow({
  name,
  token,
  uses,
  expanded,
  onToggle,
  failure,
  onRename,
  onSet,
  onDelete,
}: {
  name: string;
  token: TokenValue;
  /** How many places use the token. */
  uses: number;
  expanded: boolean;
  onToggle: () => void;
  failure: ErrorText | null;
  onRename: (to: string) => boolean;
  /** False when the document refused it. */
  onSet: (value: TokenValue) => boolean;
  onDelete: () => void;
}) {
  const tokens = useEditorStore((state) => state.doc.tokens);
  const editable = useEditingAllowed();
  const bodyId = useId();
  const nameId = useId();
  const kindId = useId();
  const valueId = useId();
  const kind = kindOf(token);
  const inUse = uses > 0;

  const parseName = (text: string): Parsed<string> => {
    const trimmed = text.trim();
    const error = tokenNameError(tokens, trimmed, name);
    return error === null ? { ok: true, value: trimmed } : { ok: false, error };
  };
  const setValue = (value: TokenValue): boolean | void => {
    if (!sameValue(value, token)) return onSet(value);
  };

  return (
    <li className={styles.row} data-testid="token-row" data-token={name}>
      <button
        type="button"
        className={styles.rowHead}
        aria-expanded={expanded}
        aria-controls={expanded ? bodyId : undefined}
        onClick={onToggle}
      >
        {token.type === 'color' && (
          <span
            className={styles.swatch}
            style={{ background: token.value }}
            data-testid="token-swatch"
            aria-hidden="true"
          />
        )}
        <span className={styles.name}>{name}</span>
        <span className={styles.value}>{tokenValueText(token)}</span>
        <span className={styles.count} data-testid="token-usage-count">
          {uses}곳
        </span>
      </button>
      {expanded && (
        <div id={bodyId} className={styles.body}>
          <div className={fieldStyles.field}>
            <label className={fieldStyles.label} htmlFor={nameId}>
              이름
            </label>
            <CommitInput id={nameId} value={name} parse={parseName} onCommit={onRename} />
          </div>
          <div className={fieldStyles.field}>
            <label className={fieldStyles.label} htmlFor={kindId}>
              종류
            </label>
            <select
              id={kindId}
              className={fieldStyles.input}
              value={kind}
              disabled={!editable || inUse}
              title={inUse ? `${uses}곳에서 쓰는 중이라 종류를 바꿀 수 없습니다` : undefined}
              onChange={(event) =>
                setValue(convertToken(token, event.target.value as TokenKindChoice))
              }
            >
              {TOKEN_KIND_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div className={fieldStyles.field}>
            <label className={fieldStyles.label} htmlFor={valueId}>
              값
            </label>
            <div className={fieldStyles.valueRow}>
              {token.type === 'color' && (
                <ColorInput
                  key={colorInputValue(token.value)}
                  label={`${name} 색 고르기`}
                  value={token.value}
                  onPick={(value) => setValue({ type: 'color', value })}
                />
              )}
              <CommitInput
                id={valueId}
                value={tokenInputText(token)}
                parse={(text) => parseTokenValue(kind, text)}
                onCommit={setValue}
              />
            </div>
          </div>
          {failure !== null && (
            <p role="alert" className={fieldStyles.error} data-testid="token-error">
              {failure.message}
            </p>
          )}
          <div className={styles.actions}>
            <button
              type="button"
              className={fieldStyles.smallButton}
              disabled={!editable}
              aria-label={`${name} 삭제`}
              onClick={onDelete}
            >
              삭제
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

/**
 * The browser's color picker. It edits once the picker closes (the native
 * change event), not on every color it passes through while dragging.
 */
function ColorInput({
  label,
  value,
  onPick,
}: {
  label: string;
  value: string;
  onPick: (value: string) => void;
}) {
  const editable = useEditingAllowed();
  const ref = useRef<HTMLInputElement>(null);
  const pick = useRef(onPick);
  useEffect(() => {
    pick.current = onPick;
  });
  useEffect(() => {
    const input = ref.current;
    if (input === null) return;
    const onChange = () => pick.current(input.value);
    input.addEventListener('change', onChange);
    return () => input.removeEventListener('change', onChange);
  }, []);
  return (
    <input
      // Uncontrolled, so dragging in the picker does not fight React; the caller remounts it per value.
      ref={ref}
      type="color"
      className={styles.color}
      defaultValue={colorInputValue(value)}
      disabled={!editable}
      aria-label={label}
    />
  );
}

/** "토큰 추가": group (sets the name's prefix and kind), name, kind and value, checked before the op. */
function AddTokenForm({
  initialGroup,
  onAdd,
  onCancel,
}: {
  initialGroup: TokenGroupId;
  /** Sends the op; returns why the document refused it, or null when added. */
  onAdd: (name: string, value: TokenValue) => string | null;
  onCancel: () => void;
}) {
  const tokens = useEditorStore((state) => state.doc.tokens);
  const editable = useEditingAllowed();
  const first = TOKEN_GROUPS.find((group) => group.id === initialGroup) ?? TOKEN_GROUPS[0]!;
  const [group, setGroup] = useState(first);
  const [name, setName] = useState(first.prefix);
  const [kind, setKind] = useState<TokenKindChoice>(first.kind);
  const [value, setValue] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [valueError, setValueError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const ids = { group: useId(), name: useId(), kind: useId(), value: useId() };
  const nameErrorId = `${ids.name}-error`;
  const valueErrorId = `${ids.value}-error`;

  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  const changeGroup = (id: string) => {
    const next = TOKEN_GROUPS.find((candidate) => candidate.id === id);
    if (next === undefined) return;
    // A name still at the old prefix (nothing typed after it) follows the group.
    if (name === group.prefix) setName(next.prefix);
    setGroup(next);
    setKind(next.kind);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    const badName = tokenNameError(tokens, trimmed);
    const parsed = parseTokenValue(kind, value);
    setNameError(badName);
    setValueError(parsed.ok ? null : parsed.error);
    if (badName !== null || !parsed.ok) return;
    // Refused anyway (the document changed under the form): the typed values stay.
    setNameError(onAdd(trimmed, parsed.value));
  };

  return (
    <form className={styles.form} aria-label="토큰 추가" onSubmit={submit} noValidate>
      <div className={fieldStyles.field}>
        <label className={fieldStyles.label} htmlFor={ids.group}>
          묶음
        </label>
        <select
          id={ids.group}
          className={fieldStyles.input}
          value={group.id}
          onChange={(event) => changeGroup(event.target.value)}
        >
          {TOKEN_GROUPS.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {candidate.label}
            </option>
          ))}
        </select>
      </div>
      <div className={fieldStyles.field}>
        <label className={fieldStyles.label} htmlFor={ids.name}>
          이름
        </label>
        <input
          ref={nameRef}
          id={ids.name}
          className={fieldStyles.input}
          value={name}
          aria-invalid={nameError !== null ? true : undefined}
          aria-describedby={nameError !== null ? nameErrorId : undefined}
          onChange={(event) => setName(event.target.value)}
        />
        {nameError !== null && (
          <p id={nameErrorId} role="alert" className={fieldStyles.error}>
            {nameError}
          </p>
        )}
      </div>
      <div className={fieldStyles.field}>
        <label className={fieldStyles.label} htmlFor={ids.kind}>
          종류
        </label>
        <select
          id={ids.kind}
          className={fieldStyles.input}
          value={kind}
          onChange={(event) => setKind(event.target.value as TokenKindChoice)}
        >
          {TOKEN_KIND_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      <div className={fieldStyles.field}>
        <label className={fieldStyles.label} htmlFor={ids.value}>
          값
        </label>
        <input
          id={ids.value}
          className={fieldStyles.input}
          value={value}
          placeholder={
            kind === 'color' ? '#2357d9' : kind === 'string' ? 'Inter, sans-serif' : '16'
          }
          aria-invalid={valueError !== null ? true : undefined}
          aria-describedby={valueError !== null ? valueErrorId : undefined}
          onChange={(event) => setValue(event.target.value)}
        />
        {valueError !== null && (
          <p id={valueErrorId} role="alert" className={fieldStyles.error}>
            {valueError}
          </p>
        )}
      </div>
      <div className={styles.actions}>
        <button type="button" className={fieldStyles.smallButton} onClick={onCancel}>
          취소
        </button>
        <button type="submit" className={styles.primary} disabled={!editable}>
          추가
        </button>
      </div>
    </form>
  );
}
