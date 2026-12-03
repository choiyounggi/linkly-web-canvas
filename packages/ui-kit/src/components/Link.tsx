// Copied as-is into exported projects: import nothing but react.
import type { AriaAttributes } from 'react';

/** Spread onto the root element; the renderer adds `data-lc-id`. */
type RootAttributes = AriaAttributes & {
  [key: `data-${string}`]: string | number | boolean | undefined;
};

const cx = (...names: (string | undefined)[]): string => names.filter(Boolean).join(' ');

// Browsers ignore whitespace and control characters in a scheme, so strip them before checking.
const UNSAFE_SCHEME = /^(javascript|data|vbscript):/;
const isUnsafe = (href: string): boolean =>
  UNSAFE_SCHEME.test(href.replace(/[\s\p{Cc}]/gu, '').toLowerCase());

export type LinkProps = RootAttributes & {
  label?: string;
  href?: string;
  newTab?: boolean;
  className?: string;
};

export function Link({
  label = '링크',
  href = '#',
  newTab = false,
  className,
  ...rest
}: LinkProps) {
  return (
    <a
      {...rest}
      href={isUnsafe(href) ? undefined : href}
      target={newTab ? '_blank' : undefined}
      rel={newTab ? 'noopener noreferrer' : undefined}
      className={cx('lk-link', className)}
    >
      {label}
    </a>
  );
}
