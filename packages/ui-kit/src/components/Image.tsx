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

export type ImageProps = RootAttributes & {
  src?: string | undefined;
  alt?: string | undefined;
  fit?: 'cover' | 'contain' | 'fill' | undefined;
  className?: string | undefined;
};

export function Image({ src = '', alt = '', fit = 'cover', className, ...rest }: ImageProps) {
  if (src === '') {
    // A gray placeholder until a source is set: named by alt, or hidden when there is no alt.
    return (
      <div
        {...pick(rest, /^(data|aria)-/)}
        {...(alt === '' ? { 'aria-hidden': true } : { role: 'img', 'aria-label': alt })}
        className={cx('lk-image', 'lk-image--placeholder', className)}
      />
    );
  }
  return (
    <img
      {...pick(rest, /^(data|aria)-/)}
      src={src}
      alt={alt}
      className={cx('lk-image', `lk-image--${fit}`, className)}
    />
  );
}
