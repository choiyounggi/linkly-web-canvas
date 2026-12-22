/** Spread onto the root; the canvas adds `data-lc-id`. */
type RootAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

// Types are not enforced at runtime: copy only the data-* keys.
const dataAttributes = (props: RootAttributes): RootAttributes =>
  Object.fromEntries(
    Object.entries(props).filter(([key]) => key.startsWith('data-')),
  ) as RootAttributes;

export interface LinklyTableColumn {
  key: string;
  header: string;
}

export type LinklyTableRow = Record<string, unknown>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// The canvas may pass data being edited: keep only well-formed items, never throw.
const toColumns = (value: unknown): LinklyTableColumn[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is LinklyTableColumn =>
          isObject(item) && typeof item.key === 'string' && typeof item.header === 'string',
      )
    : [];
const toRows = (value: unknown): LinklyTableRow[] =>
  Array.isArray(value) ? value.filter(isObject) : [];

/** Strings, numbers and booleans are shown; anything else (objects, null, inherited keys) is blank. */
const cellText = (row: LinklyTableRow, key: string): string => {
  const value = Object.hasOwn(row, key) ? row[key] : undefined;
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : '';
};

export type LinklyTableProps = RootAttributes & {
  columns?: LinklyTableColumn[] | undefined;
  rows?: LinklyTableRow[] | undefined;
  emptyText?: string | undefined;
  className?: string | undefined;
};

/**
 * With no rows (or no columns) one cell shows `emptyText`. `Table` puts its
 * props on the inner table, so a box around it takes the node's style and id.
 */
export function LinklyTable({
  columns,
  rows,
  emptyText = '데이터가 없습니다',
  className,
  ...rest
}: LinklyTableProps) {
  const cols = toColumns(columns);
  const body = cols.length === 0 ? [] : toRows(rows);
  return (
    <div {...dataAttributes(rest)} data-slot="table-field" className={className}>
      <Table>
        {cols.length > 0 && (
          <TableHeader>
            <TableRow>
              {cols.map((col, index) => (
                <TableHead key={index}>{col.header}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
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
    </div>
  );
}
