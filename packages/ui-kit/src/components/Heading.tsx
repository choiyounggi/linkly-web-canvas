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

const LEVELS = ['1', '2', '3', '4', '5', '6'] as const;

export type HeadingProps = RootAttributes & {
  text?: string | undefined;
  level?: (typeof LEVELS)[number] | undefined;
  className?: string | undefined;
};

export function Heading({ text = '제목', level = '2', className, ...rest }: HeadingProps) {
  // The canvas may pass a value being edited; fall back to h2 rather than render <hx>.
  const Tag = `h${LEVELS.includes(level) ? level : '2'}` as const;
  return (
    <Tag {...pick(rest, /^(data|aria)-/)} className={cx('lk-heading', className)}>
      {text}
    </Tag>
  );
}
