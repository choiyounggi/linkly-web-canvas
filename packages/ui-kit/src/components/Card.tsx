// Copied as-is into exported projects: import nothing but react.
import type { AriaAttributes, ReactNode } from 'react';

/** Spread onto the root element; the renderer adds `data-lc-id`. */
type RootAttributes = AriaAttributes & {
  [key: `data-${string}`]: string | number | boolean | undefined;
};

const cx = (...names: (string | undefined)[]): string => names.filter(Boolean).join(' ');

export type CardProps = RootAttributes & {
  variant?: 'outlined' | 'elevated';
  children?: ReactNode;
  className?: string;
};

export function Card({ variant = 'outlined', children, className, ...rest }: CardProps) {
  return (
    <div {...rest} className={cx('lk-card', `lk-card--${variant}`, className)}>
      {children}
    </div>
  );
}
