// Copied as-is into exported projects: import nothing but @mui/material.
import { Chip } from '@mui/material';

/** Spread onto the root; the canvas adds `data-lc-id`. */
type RootAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

// Types are not enforced at runtime: copy only the data-* keys.
const dataAttributes = (props: RootAttributes): RootAttributes =>
  Object.fromEntries(
    Object.entries(props).filter(([key]) => key.startsWith('data-')),
  ) as RootAttributes;

export type MuiChipProps = RootAttributes & {
  label?: string | undefined;
  color?: 'default' | 'primary' | 'secondary' | 'error' | undefined;
  variant?: 'filled' | 'outlined' | undefined;
  onClick?: (() => void) | undefined;
  className?: string | undefined;
};

export function MuiChip({
  label = '칩',
  color = 'default',
  variant = 'filled',
  onClick,
  className,
  ...rest
}: MuiChipProps) {
  return (
    <Chip
      {...dataAttributes(rest)}
      className={className}
      label={label}
      color={color}
      variant={variant}
      onClick={onClick === undefined ? undefined : () => onClick()}
    />
  );
}
