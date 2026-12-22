/** Spread onto the root; the canvas adds `data-lc-id`. */
type RootAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

// Types are not enforced at runtime: copy only the data-* keys.
const dataAttributes = (props: RootAttributes): RootAttributes =>
  Object.fromEntries(
    Object.entries(props).filter(([key]) => key.startsWith('data-')),
  ) as RootAttributes;

export interface LinklySelectOption {
  label: string;
  value: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// The canvas may pass data being edited: keep only well-formed items, never
// throw. Radix refuses an item whose value is '' (that means nothing chosen).
const toOptions = (value: unknown): LinklySelectOption[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is LinklySelectOption =>
          isObject(item) &&
          typeof item.label === 'string' &&
          typeof item.value === 'string' &&
          item.value !== '',
      )
    : [];

export type LinklySelectProps = RootAttributes & {
  label?: string | undefined;
  options?: LinklySelectOption[] | undefined;
  value?: string | undefined;
  onChange?: ((value: string) => void) | undefined;
  className?: string | undefined;
};

/** A value no option has shows as nothing chosen. */
export function LinklySelect({
  label = '',
  options,
  value = '',
  onChange,
  className,
  ...rest
}: LinklySelectProps) {
  const id = React.useId();
  const items = toOptions(options);
  const chosen = items.some((item) => item.value === value) ? value : '';
  return (
    <div
      {...dataAttributes(rest)}
      data-slot="select-field"
      className={cn('flex flex-col gap-2', className)}
    >
      {label === '' ? null : (
        <label data-slot="label" htmlFor={id} className="text-sm leading-none font-medium">
          {label}
        </label>
      )}
      <Select value={chosen} onValueChange={(next) => onChange?.(next)}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item, index) => (
            <SelectItem key={index} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
