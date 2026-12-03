// Copied as-is into exported projects: import nothing but react.
import type { AriaAttributes, ReactNode } from 'react';

/** Spread onto the root element; the renderer adds `data-lc-id`. */
type RootAttributes = AriaAttributes & {
  [key: `data-${string}`]: string | number | boolean | undefined;
};

const cx = (...names: (string | undefined)[]): string => names.filter(Boolean).join(' ');

// Types are not enforced at runtime: copy only the attribute keys matching `pattern`.
const pick = (props: RootAttributes, pattern: RegExp): RootAttributes =>
  Object.fromEntries(Object.entries(props).filter(([key]) => pattern.test(key))) as RootAttributes;

export type CardProps = RootAttributes & {
  variant?: 'outlined' | 'elevated' | undefined;
  children?: ReactNode | undefined;
  className?: string | undefined;
};

export function Card({ variant = 'outlined', children, className, ...rest }: CardProps) {
  return (
    <div
      {...pick(rest, /^(data|aria)-/)}
      className={cx('lk-card', `lk-card--${variant}`, className)}
    >
      {children}
    </div>
  );
}
