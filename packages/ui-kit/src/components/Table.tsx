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

export interface TableColumn {
  key: string;
  header: string;
}

export type TableRow = Record<string, unknown>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// The canvas may pass data being edited: keep only well-formed items, never throw.
const toColumns = (value: unknown): TableColumn[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is TableColumn =>
          isObject(item) && typeof item.key === 'string' && typeof item.header === 'string',
      )
    : [];
const toRows = (value: unknown): TableRow[] => (Array.isArray(value) ? value.filter(isObject) : []);

/** Strings, numbers and booleans are shown; anything else (objects, null, inherited keys) is blank. */
const cellText = (row: TableRow, key: string): string => {
  const value = Object.hasOwn(row, key) ? row[key] : undefined;
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : '';
};

export type TableProps = RootAttributes & {
  columns?: TableColumn[] | undefined;
  rows?: TableRow[] | undefined;
  emptyText?: string | undefined;
  className?: string | undefined;
};

export function Table({
  columns,
  rows,
  emptyText = '데이터가 없습니다',
  className,
  ...rest
}: TableProps) {
  const cols = toColumns(columns);
  const body = toRows(rows);
  if (cols.length === 0) {
    return (
      <p {...pick(rest, /^(data|aria)-/)} className={cx('lk-table', 'lk-table--empty', className)}>
        {emptyText}
      </p>
    );
  }
  return (
    <table {...pick(rest, /^(data|aria)-/)} className={cx('lk-table', className)}>
      <thead>
        <tr>
          {cols.map((col, index) => (
            <th key={index} scope="col">
              {col.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {body.length === 0 ? (
          <tr>
            <td className="lk-table__empty" colSpan={cols.length}>
              {emptyText}
            </td>
          </tr>
        ) : (
          body.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {cols.map((col, colIndex) => (
                <td key={colIndex}>{cellText(row, col.key)}</td>
              ))}
            </tr>
          ))
        )}
      </tbody>
    </table>
  );
}
