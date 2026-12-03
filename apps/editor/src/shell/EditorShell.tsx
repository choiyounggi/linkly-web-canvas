import { staticPaletteSource, type PaletteSource } from '../palette/paletteSource';
import { EditorStoreProvider, useEditorStore } from '../store';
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
  return (
    <EditorStoreProvider>
      <ShellLayout paletteSource={paletteSource} />
    </EditorStoreProvider>
  );
}

function ShellLayout({ paletteSource }: { paletteSource: PaletteSource }) {
  const breakpoint = useEditorStore((state) => state.breakpoint);
  const setBreakpoint = useEditorStore((state) => state.setBreakpoint);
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
