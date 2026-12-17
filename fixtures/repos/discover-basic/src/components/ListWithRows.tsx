import type { Row } from '@/types';

interface ListWithRowsProps {
  rows: Row[];
  tags?: Array<string>;
  summary: { title: string; count: number };
}

export function ListWithRows({ rows, summary }: ListWithRowsProps) {
  return (
    <ul title={summary.title}>
      {rows.map((row) => (
        <li key={row.id}>{row.name}</li>
      ))}
    </ul>
  );
}
