/** Spread onto the root; the canvas adds `data-lc-id`. */
type RootAttributes = { [key: `data-${string}`]: string | number | boolean | undefined };

// Types are not enforced at runtime: copy only the data-* keys.
const dataAttributes = (props: RootAttributes): RootAttributes =>
  Object.fromEntries(
    Object.entries(props).filter(([key]) => key.startsWith('data-')),
  ) as RootAttributes;

export type LinklyDialogProps = RootAttributes & {
  open?: boolean | undefined;
  title?: string | undefined;
  children?: React.ReactNode;
  className?: string | undefined;
};

/**
 * Drawn in the page where it is placed: no portal, no overlay, not fixed. A
 * fixed box would be centered on the whole canvas there and on the browser
 * window in the app. It takes no focus, so the page around it stays usable.
 */
export function LinklyDialog({
  open = true,
  title = '대화 상자',
  children,
  className,
  ...rest
}: LinklyDialogProps) {
  return (
    <Dialog open={open} modal={false}>
      <DialogPrimitive.Content
        {...dataAttributes(rest)}
        data-slot="dialog-content"
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        className={cn(
          'relative grid w-full gap-4 rounded-xl bg-popover p-4 text-sm text-popover-foreground ring-1 ring-foreground/10 outline-none',
          className,
        )}
      >
        {/* A dialog needs a name even when the title is not shown. */}
        <DialogTitle className={title === '' ? 'sr-only' : undefined}>
          {title === '' ? '대화 상자' : title}
        </DialogTitle>
        <div data-slot="dialog-body">{children}</div>
      </DialogPrimitive.Content>
    </Dialog>
  );
}
