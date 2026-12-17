import type { ReactNode, Ref, RefObject } from 'react';

interface Base {
  id: string;
}

export interface HiddenReasonsProps extends Base {
  inputRef: RefObject<HTMLInputElement>;
  renderFooter: () => ReactNode;
  columns: 1 | 2 | 3;
  value: string | number;
  mode: 'only';
  pair: [string, number];
  format: (value: number) => string;
  callback: () => void;
  'aria-label': string;
  key?: string;
  ref?: Ref<HTMLDivElement>;
}

export function HiddenReasons({ id }: HiddenReasonsProps) {
  return <div id={id} />;
}
