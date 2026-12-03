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

export interface ListItem {
  text: string;
}

/** The canvas may pass data being edited: keep only well-formed items, never throw. */
const toItems = (value: unknown): ListItem[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is ListItem =>
          typeof item === 'object' && item !== null && typeof (item as ListItem).text === 'string',
      )
    : [];

export type ListProps = RootAttributes & {
  items?: ListItem[] | undefined;
  ordered?: boolean | undefined;
  emptyText?: string | undefined;
  className?: string | undefined;
};

export function List({
  items,
  ordered = false,
  emptyText = '항목이 없습니다',
  className,
  ...rest
}: ListProps) {
  const list = toItems(items);
  if (list.length === 0) {
    return (
      <p {...pick(rest, /^(data|aria)-/)} className={cx('lk-list', 'lk-list--empty', className)}>
        {emptyText}
      </p>
    );
  }
  const Tag = ordered ? 'ol' : 'ul';
  return (
    <Tag {...pick(rest, /^(data|aria)-/)} className={cx('lk-list', className)}>
      {list.map((item, index) => (
        <li key={index}>{item.text}</li>
      ))}
    </Tag>
  );
}
