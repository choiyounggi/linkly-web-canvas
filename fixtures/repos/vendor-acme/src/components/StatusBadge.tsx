import clsx from 'clsx';
import type { Status } from '@/types';
import styles from './StatusBadge.module.css';

export interface StatusBadgeProps {
  status: Status;
  label: string;
  className?: string;
}

/** A pill whose colour follows `status`. */
export function StatusBadge({ status, label, className }: StatusBadgeProps) {
  return <span className={clsx(styles.badge, styles[status], className)}>{label}</span>;
}
