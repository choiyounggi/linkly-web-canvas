import { memo } from 'react';

function Inner({ label }: { label: string }) {
  return <span>{label}</span>;
}

export const Wrapped = memo(Inner);

function Shown({ visible = true }: { visible?: boolean }) {
  return visible ? <i /> : null;
}

export { Shown as Renamed };
