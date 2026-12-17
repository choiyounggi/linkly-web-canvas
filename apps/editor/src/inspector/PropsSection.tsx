import type { CanvasNode, Op } from '@linkly/ir';
import type { PaletteEntry, PalettePropSpec } from '@linkly/canvas-runtime/protocol';
import { useId } from 'react';
import { CommitInput } from './CommitInput';
import { DataRowsEditor } from './DataRowsEditor';
import { SampleEditor } from './SampleEditor';
import { CheckboxField, Chip, Field, isBind, isToken, SelectField } from './fields';
import { parseDataPath, parseHandler, parseNumber, parseText, sameValue } from './parse';
import styles from './Inspector.module.css';

type Dispatch = (op: Op) => void;

/** The palette entry of an instance: found, still loading (null palette), or unknown. */
export type Manifest =
  | { state: 'found'; entry: PaletteEntry }
  | { state: 'loading' }
  | { state: 'unknown'; name: string };

export function findManifest(node: CanvasNode, palette: readonly PaletteEntry[] | null): Manifest {
  if (palette === null) return { state: 'loading' };
  const component = node.component;
  if (component === undefined) return { state: 'unknown', name: '(없음)' };
  if (component.source === 'local') return { state: 'unknown', name: component.id };
  const entry = palette.find(
    (candidate) => candidate.pack === component.pack && candidate.name === component.name,
  );
  return entry === undefined
    ? { state: 'unknown', name: `${component.pack}/${component.name}` }
    : { state: 'found', entry };
}

export function PropsSection({
  node,
  manifest,
  dispatch,
}: {
  node: CanvasNode;
  manifest: Manifest;
  dispatch: Dispatch;
}) {
  return (
    <section className={styles.section} aria-labelledby="inspector-props-title">
      <h3 id="inspector-props-title" className={styles.sectionTitle}>
        컴포넌트
      </h3>
      {manifest.state === 'loading' && (
        <p className={styles.hint} data-testid="inspector-props-loading">
          컴포넌트 정보를 불러오는 중
        </p>
      )}
      {manifest.state === 'unknown' && (
        <p className={styles.hint} data-testid="inspector-props-unknown">
          알 수 없는 컴포넌트 <code>{manifest.name}</code>
        </p>
      )}
      {manifest.state === 'found' &&
        (Object.keys(manifest.entry.props).length === 0 ? (
          <p className={styles.hint}>고칠 수 있는 속성이 없습니다</p>
        ) : (
          Object.entries(manifest.entry.props).map(([key, spec]) => (
            <PropField
              key={key}
              node={node}
              name={key}
              spec={spec}
              specs={manifest.entry.props}
              dispatch={dispatch}
            />
          ))
        ))}
    </section>
  );
}

/** A pack prop spec whose value is a plain text, choice, switch or number. */
export type ValueSpec = Extract<PalettePropSpec, { type: 'text' | 'enum' | 'boolean' | 'number' }>;

export const isValueSpec = (spec: PalettePropSpec): spec is ValueSpec =>
  spec.type === 'text' || spec.type === 'enum' || spec.type === 'boolean' || spec.type === 'number';

/**
 * The field for a text / enum / boolean / number pack prop: `current` (or the
 * spec's default when it is not that type) shown, `onSet` called with a new
 * value. Shared by a pack instance's props and a local instance's overrides.
 */
export function PackValueField({
  field,
  label,
  spec,
  current,
  onSet,
  overridden,
  onReset,
}: {
  field: string;
  label: string;
  spec: ValueSpec;
  current: unknown;
  onSet: (value: unknown) => void;
  overridden?: boolean;
  onReset?: () => void;
}) {
  const id = useId();
  const resetProps = {
    ...(overridden !== undefined && { overridden }),
    ...(onReset && { onReset }),
  };
  switch (spec.type) {
    case 'text': {
      const value = typeof current === 'string' ? current : (spec.default ?? '');
      return (
        <Field field={field} label={label} htmlFor={id} {...resetProps}>
          <CommitInput
            id={id}
            value={value}
            parse={parseText}
            onCommit={onSet}
            multiline={spec.multiline === true}
          />
        </Field>
      );
    }
    case 'enum': {
      const value = typeof current === 'string' ? current : (spec.default ?? '');
      return (
        <SelectField
          field={field}
          label={label}
          value={value}
          options={spec.options.map((option) => ({ value: option, label: option }))}
          onChange={onSet}
          {...resetProps}
        />
      );
    }
    case 'boolean':
      return (
        <CheckboxField
          field={field}
          label={label}
          checked={typeof current === 'boolean' ? current : (spec.default ?? false)}
          onChange={onSet}
          {...resetProps}
        />
      );
    case 'number': {
      const value = typeof current === 'number' ? current : spec.default;
      const rules = { min: spec.min, max: spec.max, step: spec.step };
      return (
        <Field field={field} label={label} htmlFor={id} {...resetProps}>
          <CommitInput
            id={id}
            value={value === undefined ? '' : String(value)}
            parse={(text) => parseNumber(text, rules)}
            onCommit={onSet}
          />
        </Field>
      );
    }
  }
}

function PropField({
  node,
  name,
  spec,
  specs,
  dispatch,
}: {
  node: CanvasNode;
  name: string;
  spec: PalettePropSpec;
  /** Every prop of the component, for data props that refer to one another (fieldsFrom). */
  specs: Readonly<Record<string, PalettePropSpec>>;
  dispatch: Dispatch;
}) {
  const id = useId();
  const field = `props.${name}`;
  const label = spec.label ?? name;
  const current = node.props[name];
  const setProp = (value: unknown) => {
    if (!sameValue(value, current)) {
      dispatch({ t: 'setProps', id: node.id, patch: { [name]: value } });
    }
  };

  // A bound or token value: only removing it is offered here (binding a new path is the data prop's job).
  if (spec.type !== 'event' && (isBind(current) || isToken(current))) {
    const text = isBind(current) ? `데이터: ${current.bind}` : `토큰: ${current.token}`;
    return (
      <Field field={field} label={label}>
        <Chip
          text={text}
          action="연결 해제"
          actionLabel={`${label} 연결 해제`}
          onAction={() => setProp(null)}
        />
        {spec.type === 'data' && isBind(current) && (
          <SampleEditor
            label={label}
            value={current}
            spec={spec}
            siblingProps={node.props}
            onApply={setProp}
          />
        )}
      </Field>
    );
  }

  switch (spec.type) {
    case 'text':
    case 'enum':
    case 'boolean':
    case 'number':
      return (
        <PackValueField field={field} label={label} spec={spec} current={current} onSet={setProp} />
      );
    case 'event': {
      const handler = node.events?.[name] ?? null;
      return (
        <Field field={field} label={label} htmlFor={id}>
          <CommitInput
            id={id}
            value={handler ?? ''}
            parse={parseHandler}
            onCommit={(next) => {
              if (next !== handler) {
                dispatch({ t: 'setEvent', id: node.id, event: name, handler: next });
              }
            }}
          />
          <p className={styles.hint}>{spec.signature}</p>
        </Field>
      );
    }
    case 'data':
      return (
        // With a rows editor, the prop's label heads the rows and the path input has its own.
        <Field field={field} label={label} {...(spec.fields === undefined && { htmlFor: id })}>
          {spec.fields !== undefined && (
            <DataRowsEditor
              label={label}
              fields={spec.fields}
              value={current}
              // Another prop's fields come from these rows' keys (Table rows → columns).
              needsKeys={Object.values(specs).some(
                (other) => other.type === 'data' && other.fieldsFrom === name,
              )}
              onSet={setProp}
            />
          )}
          {spec.fields !== undefined && (
            <label className={styles.label} htmlFor={id}>
              데이터 연결 경로
            </label>
          )}
          <CommitInput
            id={id}
            value=""
            parse={parseDataPath}
            onCommit={(path) => setProp(path === null ? null : { bind: path })}
          />
          <p className={styles.hint}>데이터 경로 (예: user.name)</p>
        </Field>
      );
    case 'slot':
      return (
        <Field field={field} label={label}>
          <p className={styles.hint}>캔버스에서 안에 넣으세요</p>
        </Field>
      );
  }
}
