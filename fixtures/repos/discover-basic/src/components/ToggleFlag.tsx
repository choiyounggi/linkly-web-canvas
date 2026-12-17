export function ToggleFlag({ on = false, label }: { on?: boolean; label?: string | undefined }) {
  return <button aria-pressed={on}>{label}</button>;
}
