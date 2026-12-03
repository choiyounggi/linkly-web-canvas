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

export type TextProps = RootAttributes & {
  /** Line breaks are kept (`white-space: pre-wrap`). */
  text?: string | undefined;
  className?: string | undefined;
};

export function Text({ text = '텍스트', className, ...rest }: TextProps) {
  return (
    <p {...pick(rest, /^(data|aria)-/)} className={cx('lk-text', className)}>
      {text}
    </p>
  );
}
