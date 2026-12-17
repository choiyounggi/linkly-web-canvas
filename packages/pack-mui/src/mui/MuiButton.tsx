// Copied as-is into exported projects: import nothing but @mui/material.
import { Button } from '@mui/material';

/** Spread onto the root; the canvas adds `data-lc-id`. */
type RootAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

// Types are not enforced at runtime: copy only the data-* keys.
const dataAttributes = (props: RootAttributes): RootAttributes =>
  Object.fromEntries(
    Object.entries(props).filter(([key]) => key.startsWith('data-')),
  ) as RootAttributes;

export type MuiButtonProps = RootAttributes & {
  label?: string | undefined;
  variant?: 'text' | 'outlined' | 'contained' | undefined;
  color?: 'primary' | 'secondary' | 'error' | undefined;
  size?: 'small' | 'medium' | 'large' | undefined;
  disabled?: boolean | undefined;
  onClick?: (() => void) | undefined;
  className?: string | undefined;
};

export function MuiButton({
  label = '버튼',
  variant = 'contained',
  color = 'primary',
  size = 'medium',
  disabled = false,
  onClick,
  className,
  ...rest
}: MuiButtonProps) {
  return (
    <Button
      {...dataAttributes(rest)}
      className={className}
      variant={variant}
      color={color}
      size={size}
      disabled={disabled}
      onClick={onClick === undefined ? undefined : () => onClick()}
    >
      {label}
    </Button>
  );
}
