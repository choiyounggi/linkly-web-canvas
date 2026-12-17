import type { ReactNode } from 'react';

export function CardWithChildren(props: {
  title: string;
  children?: ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <section>
      <h2>{props.title}</h2>
      {props.children}
      <footer>{props.footer}</footer>
    </section>
  );
}
