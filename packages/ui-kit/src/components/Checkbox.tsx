// Copied as-is into exported projects: import nothing but react.
import type { AriaAttributes } from 'react';

/** `data-*` goes on the root (the renderer adds `data-lc-id`), `aria-*` on the form control. */
type RootAttributes = AriaAttributes & {
  [key: `data-${string}`]: string | number | boolean | undefined;
};

const cx = (...names: (string | undefined)[]): string => names.filter(Boolean).join(' ');

// Types are not enforced at runtime: copy only the attribute keys matching `pattern`.
const pick = (props: RootAttributes, pattern: RegExp): RootAttributes =>
  Object.fromEntries(Object.entries(props).filter(([key]) => pattern.test(key))) as RootAttributes;

export type CheckboxProps = RootAttributes & {
  label?: string | undefined;
  defaultChecked?: boolean | undefined;
  name?: string | undefined;
  disabled?: boolean | undefined;
  onChange?: ((checked: boolean) => void) | undefined;
  className?: string | undefined;
};

/** Uncontrolled: `defaultChecked` sets the starting state only. */
export function Checkbox({
  label = '체크박스',
  defaultChecked = false,
  name = '',
  disabled = false,
  onChange,
  className,
  ...rest
}: CheckboxProps) {
  return (
    <label {...pick(rest, /^data-/)} className={cx('lk-checkbox', className)}>
      <input
        {...pick(rest, /^aria-/)}
        type="checkbox"
        className="lk-checkbox__control"
        name={name || undefined}
        defaultChecked={defaultChecked}
        disabled={disabled}
        onChange={(event) => onChange?.(event.currentTarget.checked)}
      />
      <span className="lk-checkbox__label">{label}</span>
    </label>
  );
}
