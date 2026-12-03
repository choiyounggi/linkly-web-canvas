// Copied as-is into exported projects: import nothing but react.
import type { AriaAttributes } from 'react';

/** Spread onto the root element; the renderer adds `data-lc-id`. */
type RootAttributes = AriaAttributes & {
  [key: `data-${string}`]: string | number | boolean | undefined;
};

const cx = (...names: (string | undefined)[]): string => names.filter(Boolean).join(' ');

const LEVELS = ['1', '2', '3', '4', '5', '6'] as const;

export type HeadingProps = RootAttributes & {
  text?: string;
  level?: (typeof LEVELS)[number];
  className?: string;
};

export function Heading({ text = '제목', level = '2', className, ...rest }: HeadingProps) {
  // The canvas may pass a value being edited; fall back to h2 rather than render <hx>.
  const Tag = `h${LEVELS.includes(level) ? level : '2'}` as const;
  return (
    <Tag {...rest} className={cx('lk-heading', className)}>
      {text}
    </Tag>
  );
}
