// The 변형 row above the state tabs while a component's original is shown:
// one select per axis picks the option the canvas previews and the style
// section edits (모든 변형(기본): the base style), and with two or more
// options picked, which axis's layer the style edits go into.
import type { VariantDef } from '@linkly/ir';
import { useId } from 'react';
import { useEditorStore } from '../store';
import styles from './Inspector.module.css';

export const ALL_VARIANTS_LABEL = '모든 변형(기본)';

export function VariantTargetBar({ axes }: { axes: readonly VariantDef[] }) {
  const baseId = useId();
  const target = useEditorStore((state) => state.variantTarget);
  const writeAxis = useEditorStore((state) => state.variantWriteAxis);
  const desktop = useEditorStore((state) => state.breakpoint === 'desktop');
  const setVariantTarget = useEditorStore((state) => state.setVariantTarget);
  const setVariantWriteAxis = useEditorStore((state) => state.setVariantWriteAxis);
  const chosen = axes.filter((axis) => target !== null && Object.hasOwn(target, axis.name));
  const headingId = `${baseId}-title`;
  const blockedId = `${baseId}-blocked`;

  return (
    <div
      className={styles.variantTarget}
      role="group"
      aria-labelledby={headingId}
      data-testid="variant-target"
    >
      <p id={headingId} className={styles.label}>
        변형
      </p>
      {axes.map((axis, index) => {
        const id = `${baseId}-${index}`;
        return (
          <div key={axis.name} className={styles.field}>
            <label className={styles.label} htmlFor={id}>
              {axis.name}
            </label>
            <select
              id={id}
              className={styles.input}
              value={target !== null && Object.hasOwn(target, axis.name) ? target[axis.name] : ''}
              disabled={!desktop}
              aria-describedby={desktop ? undefined : blockedId}
              data-testid="variant-target-select"
              data-axis={axis.name}
              onChange={(event) =>
                setVariantTarget(axis.name, event.target.value === '' ? null : event.target.value)
              }
            >
              <option value="">{ALL_VARIANTS_LABEL}</option>
              {axis.options.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </div>
        );
      })}
      {chosen.length >= 2 && (
        <fieldset className={styles.radioRow} data-testid="variant-write-axis">
          <legend>스타일 쓰는 축</legend>
          {chosen.map((axis) => (
            <label key={axis.name}>
              <input
                type="radio"
                name={`${baseId}-write`}
                checked={writeAxis === axis.name}
                onChange={() => setVariantWriteAxis(axis.name)}
              />
              {axis.name}
            </label>
          ))}
        </fieldset>
      )}
      {!desktop && (
        <p id={blockedId} className={styles.hint}>
          변형 스타일은 Desktop에서 고칩니다
        </p>
      )}
    </div>
  );
}
