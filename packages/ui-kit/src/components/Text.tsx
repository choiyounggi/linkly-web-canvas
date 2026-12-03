// Copied as-is into exported projects: import nothing but react.
import type { AriaAttributes } from 'react';

/** Spread onto the root element; the renderer adds `data-lc-id`. */
type RootAttributes = AriaAttributes & {
  [key: `data-${string}`]: string | number | boolean | undefined;
};

const cx = (...names: (string | undefined)[]): string => names.filter(Boolean).join(' ');

export type TextProps = RootAttributes & {
  /** Line breaks are kept (`white-space: pre-wrap`). */
  text?: string;
  className?: string;
};

export function Text({ text = '텍스트', className, ...rest }: TextProps) {
  return (
    <p {...rest} className={cx('lk-text', className)}>
      {text}
    </p>
  );
}
