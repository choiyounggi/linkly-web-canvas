// Copied as-is into exported projects: import nothing but @mui/material.
import { Tab, Tabs } from '@mui/material';

/** Spread onto the root; the canvas adds `data-lc-id`. */
type RootAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

// Types are not enforced at runtime: copy only the data-* keys.
const dataAttributes = (props: RootAttributes): RootAttributes =>
  Object.fromEntries(
    Object.entries(props).filter(([key]) => key.startsWith('data-')),
  ) as RootAttributes;

export interface MuiTabItem {
  label: string;
  value: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// The canvas may pass data being edited: keep only well-formed items, never throw.
const toItems = (value: unknown): MuiTabItem[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is MuiTabItem =>
          isObject(item) && typeof item.label === 'string' && typeof item.value === 'string',
      )
    : [];

export type MuiTabsProps = RootAttributes & {
  items?: MuiTabItem[] | undefined;
  value?: string | undefined;
  onChange?: ((value: string) => void) | undefined;
  className?: string | undefined;
};

/** A value no item has selects no tab. */
export function MuiTabs({ items, value = '', onChange, className, ...rest }: MuiTabsProps) {
  const tabs = toItems(items);
  const selected = tabs.some((tab) => tab.value === value) ? value : false;
  return (
    <Tabs
      {...dataAttributes(rest)}
      className={className}
      value={selected}
      onChange={(_event, next: string) => onChange?.(next)}
    >
      {tabs.map((tab, index) => (
        <Tab key={index} label={tab.label} value={tab.value} />
      ))}
    </Tabs>
  );
}
