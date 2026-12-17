// Types imported through the `@/*` path of tsconfig.json.
export type Size = 'sm' | 'md' | 'lg';

export interface Row {
  id: string;
  name: string;
  age: number;
  active?: boolean;
}
