// "예시 데이터" under a bound data prop: JSON the canvas shows until real data
// arrives and the generated type follows. 적용 checks it (sampleCheck.ts) and
// writes `{ bind, sample }`, or `{ bind }` when the box is empty.
import type { DataSpec } from '@linkly/codegen/samples';
import { useId, useState } from 'react';
import { useEditingAllowed } from '../shell/editingAllowed';
import { checkSample, currentTypeText } from './sampleCheck';
import styles from './Inspector.module.css';

const sampleText = (value: { sample?: unknown }): string =>
  'sample' in value ? JSON.stringify(value.sample, null, 2) : '';

export function SampleEditor({
  label,
  value,
  spec,
  siblingProps,
  onApply,
}: {
  label: string;
  /** The prop's current value. */
  value: { bind: string; sample?: unknown };
  spec: DataSpec;
  /** The node's props, for a spec whose fields come from another prop (fieldsFrom). */
  siblingProps: Readonly<Record<string, unknown>>;
  onApply: (value: { bind: string; sample?: unknown }) => void;
}) {
  const id = useId();
  const errorId = `${id}-error`;
  const disabled = !useEditingAllowed();
  const docText = sampleText(value);
  const [text, setText] = useState(docText);
  const [seen, setSeen] = useState(docText);
  const [error, setError] = useState<string | null>(null);
  if (seen !== docText) {
    // Applied here, undone, or changed elsewhere: show the document's sample.
    setSeen(docText);
    setText(docText);
    setError(null);
  }
  const typeText = currentTypeText(value, spec, siblingProps);

  const apply = () => {
    const checked = checkSample(text, value.bind, spec, siblingProps);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setError(null);
    onApply(checked.value);
  };

  return (
    <div className={styles.sampleEditor} data-testid="sample-editor">
      <label className={styles.label} htmlFor={id}>
        예시 데이터
      </label>
      <textarea
        id={id}
        className={styles.input}
        rows={4}
        spellCheck={false}
        placeholder='[{ "name": "홍길동" }]'
        value={text}
        disabled={disabled}
        aria-invalid={error !== null ? true : undefined}
        aria-describedby={error !== null ? errorId : undefined}
        onChange={(event) => setText(event.target.value)}
      />
      <div className={styles.actionRow}>
        <button
          type="button"
          className={styles.smallButton}
          aria-label={`${label} 예시 데이터 적용`}
          disabled={disabled}
          onClick={apply}
        >
          적용
        </button>
      </div>
      {error !== null ? (
        <p id={errorId} role="alert" className={styles.error}>
          {error}
        </p>
      ) : (
        typeText !== null && (
          <p className={styles.hint} data-testid="sample-type">
            생성 타입: <code>{typeText}</code>
          </p>
        )
      )}
    </div>
  );
}
