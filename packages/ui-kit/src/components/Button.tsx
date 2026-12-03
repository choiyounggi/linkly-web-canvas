// Copied as-is into exported projects: import nothing but react.
import type { AriaAttributes } from 'react';

/** Spread onto the root element; the renderer adds `data-lc-id`. */
type RootAttributes = AriaAttributes & {
  [key: `data-${string}`]: string | number | boolean | undefined;
};

const cx = (...names: (string | undefined)[]): string => names.filter(Boolean).join(' ');

export type ButtonProps = RootAttributes & {
  label?: string;
  variant?: 'primary' | 'secondary' | 'ghost';
  size?: 'sm' | 'md' | 'lg';
  disabled?: boolean;
  type?: 'button' | 'submit' | 'reset';
  onClick?: () => void;
  className?: string;
};

export function Button({
  label = '버튼',
  variant = 'primary',
  size = 'md',
  disabled = false,
  type = 'button',
  onClick,
  className,
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      // A disabled button never dispatches click, so onClick is not called.
      disabled={disabled}
      type={type}
      className={cx('lk-button', `lk-button--${variant}`, `lk-button--${size}`, className)}
      onClick={() => onClick?.()}
    >
      {label}
    </button>
  );
}
