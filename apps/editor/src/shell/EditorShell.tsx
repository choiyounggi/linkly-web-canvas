import { useState } from 'react';
import { staticPaletteSource, type PaletteSource } from '../palette/paletteSource';
import type { BreakpointId } from './breakpoints';
import { CanvasArea } from './CanvasArea';
import { Inspector } from './Inspector';
import { LeftPanel } from './LeftPanel';
import { TopBar } from './TopBar';
import styles from './EditorShell.module.css';

export function EditorShell({
  paletteSource = staticPaletteSource,
}: {
  paletteSource?: PaletteSource;
}) {
  const [breakpoint, setBreakpoint] = useState<BreakpointId>('desktop');
  return (
    <div className={styles.shell} data-testid="editor-shell">
      <TopBar breakpoint={breakpoint} onBreakpointChange={setBreakpoint} />
      <div className={styles.body}>
        <LeftPanel paletteSource={paletteSource} />
        <CanvasArea breakpoint={breakpoint} />
        <Inspector />
      </div>
    </div>
  );
}
