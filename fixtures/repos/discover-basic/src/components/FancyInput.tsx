import { forwardRef } from 'react';

export interface FancyInputProps {
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

export const FancyInput = forwardRef<HTMLInputElement, FancyInputProps>(function FancyInput(
  { placeholder = '입력', disabled = false, className },
  ref,
) {
  return <input ref={ref} placeholder={placeholder} disabled={disabled} className={className} />;
});
