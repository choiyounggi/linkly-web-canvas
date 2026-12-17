// Copied as-is into exported projects: import nothing but @mui/material.
import { Table, TableBody, TableCell, TableHead, TableRow } from '@mui/material';

/** Spread onto the root; the canvas adds `data-lc-id`. */
type RootAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

// Types are not enforced at runtime: copy only the data-* keys.
const dataAttributes = (props: RootAttributes): RootAttributes =>
  Object.fromEntries(
    Object.entries(props).filter(([key]) => key.startsWith('data-')),
  ) as RootAttributes;

export interface MuiTableColumn {
  key: string;
  header: string;
}

export type MuiTableRow = Record<string, unknown>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// The canvas may pass data being edited: keep only well-formed items, never throw.
const toColumns = (value: unknown): MuiTableColumn[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is MuiTableColumn =>
          isObject(item) && typeof item.key === 'string' && typeof item.header === 'string',
      )
    : [];
const toRows = (value: unknown): MuiTableRow[] =>
  Array.isArray(value) ? value.filter(isObject) : [];

/** Strings, numbers and booleans are shown; anything else (objects, null, inherited keys) is blank. */
const cellText = (row: MuiTableRow, key: string): string => {
  const value = Object.hasOwn(row, key) ? row[key] : undefined;
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : '';
};

export type MuiTableProps = RootAttributes & {
  columns?: MuiTableColumn[] | undefined;
  rows?: MuiTableRow[] | undefined;
  emptyText?: string | undefined;
  className?: string | undefined;
};

/** With no rows (or no columns) one cell shows `emptyText`. */
export function MuiTable({
  columns,
  rows,
  emptyText = '데이터가 없습니다',
  className,
  ...rest
}: MuiTableProps) {
  const cols = toColumns(columns);
  const body = cols.length === 0 ? [] : toRows(rows);
  return (
    <Table {...dataAttributes(rest)} className={className}>
      {cols.length > 0 && (
        <TableHead>
          <TableRow>
            {cols.map((col, index) => (
              <TableCell key={index}>{col.header}</TableCell>
            ))}
          </TableRow>
        </TableHead>
      )}
      <TableBody>
        {body.length === 0 ? (
          <TableRow>
            <TableCell colSpan={Math.max(cols.length, 1)}>{emptyText}</TableCell>
          </TableRow>
        ) : (
          body.map((row, rowIndex) => (
            <TableRow key={rowIndex}>
              {cols.map((col, colIndex) => (
                <TableCell key={colIndex}>{cellText(row, col.key)}</TableCell>
              ))}
            </TableRow>
          ))
        )}
      </TableBody>
    </Table>
  );
}
