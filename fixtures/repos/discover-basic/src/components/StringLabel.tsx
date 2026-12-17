interface StringLabelProps {
  text: string;
  className?: string;
}

export function StringLabel({ text = '라벨', className }: StringLabelProps) {
  return <span className={className}>{text}</span>;
}
