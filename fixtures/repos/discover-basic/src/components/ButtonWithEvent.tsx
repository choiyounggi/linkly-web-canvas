import type { Row } from '@/types';

interface ButtonWithEventProps {
  label: string;
  onClick?: () => void;
  onSave: (row: Row, index: number) => Promise<void>;
}

export function ButtonWithEvent({ label, onClick }: ButtonWithEventProps) {
  return <button onClick={onClick}>{label}</button>;
}
