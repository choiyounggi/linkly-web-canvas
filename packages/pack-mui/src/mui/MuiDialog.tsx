// Copied as-is into exported projects: import nothing but @mui/material.
import { Dialog, DialogContent, DialogTitle, type DialogProps } from '@mui/material';

/** Spread onto the root; the canvas adds `data-lc-id`. */
type RootAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

// Types are not enforced at runtime: copy only the data-* keys.
const dataAttributes = (props: RootAttributes): RootAttributes =>
  Object.fromEntries(
    Object.entries(props).filter(([key]) => key.startsWith('data-')),
  ) as RootAttributes;

export type MuiDialogProps = RootAttributes & {
  open?: boolean | undefined;
  title?: string | undefined;
  children?: DialogProps['children'] | undefined;
  className?: string | undefined;
};

/** Drawn where it is placed (disablePortal), so the canvas iframe shows it. */
export function MuiDialog({
  open = true,
  title = '대화 상자',
  children,
  className,
  ...rest
}: MuiDialogProps) {
  return (
    <Dialog {...dataAttributes(rest)} className={className} open={open} disablePortal>
      {title === '' ? null : <DialogTitle>{title}</DialogTitle>}
      <DialogContent>{children}</DialogContent>
    </Dialog>
  );
}
