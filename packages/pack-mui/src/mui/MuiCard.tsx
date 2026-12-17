// Copied as-is into exported projects: import nothing but @mui/material.
import { Card, CardContent, type CardProps } from '@mui/material';

/** Spread onto the root; the canvas adds `data-lc-id`. */
type RootAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

// Types are not enforced at runtime: copy only the data-* keys.
const dataAttributes = (props: RootAttributes): RootAttributes =>
  Object.fromEntries(
    Object.entries(props).filter(([key]) => key.startsWith('data-')),
  ) as RootAttributes;

export type MuiCardProps = RootAttributes & {
  children?: CardProps['children'] | undefined;
  className?: string | undefined;
};

export function MuiCard({ children, className, ...rest }: MuiCardProps) {
  return (
    <Card {...dataAttributes(rest)} className={className}>
      <CardContent>{children}</CardContent>
    </Card>
  );
}
