export const BREAKPOINTS = [
  { id: 'desktop', name: 'Desktop', width: 1440 },
  { id: 'tablet', name: 'Tablet', width: 768 },
  { id: 'mobile', name: 'Mobile', width: 375 },
] as const;

export type Breakpoint = (typeof BREAKPOINTS)[number];
export type BreakpointId = Breakpoint['id'];

/** The editor needs at least this viewport width; below it a notice is shown. */
export const EDITOR_MIN_WIDTH_QUERY = '(min-width: 768px)';
