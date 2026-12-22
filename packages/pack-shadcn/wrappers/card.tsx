/** Spread onto the root; the canvas adds `data-lc-id`. */
type RootAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

// Types are not enforced at runtime: copy only the data-* keys.
const dataAttributes = (props: RootAttributes): RootAttributes =>
  Object.fromEntries(
    Object.entries(props).filter(([key]) => key.startsWith('data-')),
  ) as RootAttributes;

export type LinklyCardProps = RootAttributes & {
  children?: React.ReactNode;
  className?: string | undefined;
};

export function LinklyCard({ children, className, ...rest }: LinklyCardProps) {
  return (
    <Card {...dataAttributes(rest)} className={className}>
      <CardContent>{children}</CardContent>
    </Card>
  );
}
