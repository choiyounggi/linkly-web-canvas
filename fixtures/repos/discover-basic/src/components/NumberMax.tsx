export function NumberMax({ max = 10, offset = -2 }: { max: number; offset?: number }) {
  return <meter max={max} value={offset} />;
}
