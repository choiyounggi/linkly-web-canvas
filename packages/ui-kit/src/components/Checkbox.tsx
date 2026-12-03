// Copied as-is into exported projects: import nothing but react.
import type { AriaAttributes } from 'react';

/** Spread onto the root element; the renderer adds `data-lc-id`. */
type RootAttributes = AriaAttributes & {
  [key: `data-${string}`]: string | number | boolean | undefined;
};

const cx = (...names: (string | undefined)[]): string => names.filter(Boolean).join(' ');

export type CheckboxProps = RootAttributes & {
  label?: string;
  defaultChecked?: boolean;
  name?: string;
  disabled?: boolean;
  onChange?: (checked: boolean) => void;
  className?: string;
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
    <label {...rest} className={cx('lk-checkbox', className)}>
      <input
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
