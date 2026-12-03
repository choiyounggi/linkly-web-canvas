// Copied as-is into exported projects: import nothing but react.
import type { AriaAttributes } from 'react';

/** Spread onto the root element; the renderer adds `data-lc-id`. */
type RootAttributes = AriaAttributes & {
  [key: `data-${string}`]: string | number | boolean | undefined;
};

const cx = (...names: (string | undefined)[]): string => names.filter(Boolean).join(' ');

// Types are not enforced at runtime: copy only the attribute keys matching `pattern`.
const pick = (props: RootAttributes, pattern: RegExp): RootAttributes =>
  Object.fromEntries(Object.entries(props).filter(([key]) => pattern.test(key))) as RootAttributes;

// Browsers ignore whitespace and control characters in a scheme, so strip them before checking.
const UNSAFE_SCHEME = /^(javascript|data|vbscript):/;
const isUnsafe = (href: string): boolean =>
  UNSAFE_SCHEME.test(href.replace(/[\s\p{Cc}]/gu, '').toLowerCase());

export type LinkProps = RootAttributes & {
  label?: string | undefined;
  href?: string | undefined;
  newTab?: boolean | undefined;
  className?: string | undefined;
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
      {...pick(rest, /^(data|aria)-/)}
      // The canvas may pass a non-string value being edited: drop it rather than throw.
      href={typeof href === 'string' && !isUnsafe(href) ? href : undefined}
      target={newTab ? '_blank' : undefined}
      rel={newTab ? 'noopener noreferrer' : undefined}
      className={cx('lk-link', className)}
    >
      {label}
    </a>
  );
}
