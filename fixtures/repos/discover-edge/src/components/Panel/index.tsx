type Extra = { count: number } & React.HTMLAttributes<HTMLDivElement>;

export function Panel({ count }: Extra) {
  return <div>{count}</div>;
}
