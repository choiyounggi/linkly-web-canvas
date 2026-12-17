import type { ReactNode } from 'react';

interface GenericListProps<T> {
  title: string;
  items: T[];
  renderItem: (item: T) => ReactNode;
}

export function GenericList<T>({ title, items, renderItem }: GenericListProps<T>) {
  return (
    <section>
      <h2>{title}</h2>
      {items.map(renderItem)}
    </section>
  );
}
