// Copied as-is into exported projects: import nothing but @mui/material.
import { MenuItem, TextField } from '@mui/material';

/** Spread onto the root; the canvas adds `data-lc-id`. */
type RootAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

// Types are not enforced at runtime: copy only the data-* keys.
const dataAttributes = (props: RootAttributes): RootAttributes =>
  Object.fromEntries(
    Object.entries(props).filter(([key]) => key.startsWith('data-')),
  ) as RootAttributes;

export interface MuiSelectOption {
  label: string;
  value: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// The canvas may pass data being edited: keep only well-formed items, never throw.
const toOptions = (value: unknown): MuiSelectOption[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is MuiSelectOption =>
          isObject(item) && typeof item.label === 'string' && typeof item.value === 'string',
      )
    : [];

export type MuiSelectProps = RootAttributes & {
  label?: string | undefined;
  options?: MuiSelectOption[] | undefined;
  value?: string | undefined;
  onChange?: ((value: string) => void) | undefined;
  className?: string | undefined;
};

/** A value no option has shows as nothing chosen. */
export function MuiSelect({
  label = '',
  options,
  value = '',
  onChange,
  className,
  ...rest
}: MuiSelectProps) {
  const items = toOptions(options);
  const chosen = items.some((item) => item.value === value) ? value : '';
  return (
    <TextField
      {...dataAttributes(rest)}
      select
      className={className}
      label={label}
      value={chosen}
      onChange={(event) => onChange?.(event.target.value)}
    >
      {items.map((item, index) => (
        <MenuItem key={index} value={item.value}>
          {item.label}
        </MenuItem>
      ))}
    </TextField>
  );
}
