// This file has a syntax error on purpose: discover reports it and keeps going.
export function Broken({ label }: { label: string }) {
  return <span>{label}</span>;

export const Unreached = 1;
