import type { Size } from '@/types';

export interface SizeEnumProps {
  size?: Size;
  tone: 'neutral' | 'danger' | null;
}

export const SizeEnum = ({ size = 'md', tone }: SizeEnumProps) => (
  <div data-size={size} data-tone={tone ?? undefined} />
);
