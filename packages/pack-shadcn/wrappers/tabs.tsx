/** Spread onto the root; the canvas adds `data-lc-id`. */
type RootAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

// Types are not enforced at runtime: copy only the data-* keys.
const dataAttributes = (props: RootAttributes): RootAttributes =>
  Object.fromEntries(
    Object.entries(props).filter(([key]) => key.startsWith('data-')),
  ) as RootAttributes;

export interface LinklyTabItem {
  label: string;
  value: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// The canvas may pass data being edited: keep only well-formed items, never throw.
const toItems = (value: unknown): LinklyTabItem[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is LinklyTabItem =>
          isObject(item) && typeof item.label === 'string' && typeof item.value === 'string',
      )
    : [];

export type LinklyTabsProps = RootAttributes & {
  items?: LinklyTabItem[] | undefined;
  value?: string | undefined;
  onChange?: ((value: string) => void) | undefined;
  className?: string | undefined;
};

/** A value no item has selects no tab. */
export function LinklyTabs({ items, value = '', onChange, className, ...rest }: LinklyTabsProps) {
  return (
    <Tabs
      {...dataAttributes(rest)}
      className={className}
      value={value}
      onValueChange={(next) => onChange?.(next)}
    >
      <TabsList>
        {toItems(items).map((tab, index) => (
          <TabsTrigger key={index} value={tab.value}>
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
