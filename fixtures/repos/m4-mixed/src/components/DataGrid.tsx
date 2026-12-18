interface DataGridProps {
  columns: { key: string; header: string }[];
  rows: Record<string, string>[];
  dense?: boolean;
  className?: string;
}

/** A plain table: one header row from `columns`, then one row per item of `rows`. */
export function DataGrid({ columns, rows, dense = false, className }: DataGridProps) {
  const cell = {
    padding: dense ? '4px 8px' : '8px 12px',
    borderBottom: '1px solid #e5e7eb',
    textAlign: 'left' as const,
  };
  return (
    <table className={className} style={{ borderCollapse: 'collapse' }}>
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column.key} style={cell}>
              {column.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={index}>
            {columns.map((column) => (
              <td key={column.key} style={cell}>
                {row[column.key] ?? ''}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
