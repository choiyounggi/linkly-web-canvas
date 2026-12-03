import { staticPaletteSource, type PaletteSource } from '../palette/paletteSource';
import {
  CanvasLoadState,
  SaveMessages,
  SaveStatus,
  usePersistenceState,
  type Persistence,
} from '../persistence';
import { useEffect } from 'react';
import { bindSelectionToDocument, selectionStore } from '../selection/selectionStore';
import { useEditorStore, useEditorStoreApi } from '../store';
import { CanvasArea } from './CanvasArea';
import { EditingAllowedContext, isEditingAllowed } from './editingAllowed';
import { Inspector } from './Inspector';
import { LeftPanel } from './LeftPanel';
import { TopBar } from './TopBar';
import styles from './EditorShell.module.css';

/** Needs an <EditorStoreProvider> above it. */
export function EditorShell({
  paletteSource = staticPaletteSource,
  persistence,
}: {
  paletteSource?: PaletteSource;
  /** Shows the save status and holds the canvas until the project is loaded. */
  persistence?: Persistence | undefined;
}) {
  const breakpoint = useEditorStore((state) => state.breakpoint);
  const setBreakpoint = useEditorStore((state) => state.setBreakpoint);
  const save = usePersistenceState(persistence);
  const editorStore = useEditorStoreApi();
  // Deleted or reloaded nodes leave the selection.
  useEffect(() => bindSelectionToDocument(selectionStore, editorStore), [editorStore]);
  return (
    <EditingAllowedContext value={isEditingAllowed(save)}>
      <div className={styles.shell} data-testid="editor-shell">
        <TopBar
          breakpoint={breakpoint}
          onBreakpointChange={setBreakpoint}
          status={
            save !== null &&
            persistence !== undefined && (
              <SaveStatus
                state={save}
                onReload={() => void persistence.reload()}
                onRetry={() => persistence.retry()}
              />
            )
          }
          message={save !== null && <SaveMessages state={save} />}
        />
        <div className={styles.body}>
          <LeftPanel paletteSource={paletteSource} />
          {save === null || save.phase === 'ready' ? (
            <CanvasArea breakpoint={breakpoint} />
          ) : (
            <CanvasLoadState phase={save.phase} onRetry={() => void persistence?.start()} />
          )}
          <Inspector />
        </div>
      </div>
    </EditingAllowedContext>
  );
}
