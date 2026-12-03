// Copied as-is into exported projects: import nothing but react.
import type { AriaAttributes } from 'react';

/** Spread onto the root element; the renderer adds `data-lc-id`. */
type RootAttributes = AriaAttributes & {
  [key: `data-${string}`]: string | number | boolean | undefined;
};

const cx = (...names: (string | undefined)[]): string => names.filter(Boolean).join(' ');

export type ImageProps = RootAttributes & {
  src?: string;
  alt?: string;
  fit?: 'cover' | 'contain' | 'fill';
  className?: string;
};

export function Image({ src = '', alt = '', fit = 'cover', className, ...rest }: ImageProps) {
  if (src === '') {
    // A gray placeholder until a source is set.
    return (
      <div
        {...rest}
        role="img"
        aria-label={alt}
        className={cx('lk-image', 'lk-image--placeholder', className)}
      />
    );
  }
  return (
    <img {...rest} src={src} alt={alt} className={cx('lk-image', `lk-image--${fit}`, className)} />
  );
}
