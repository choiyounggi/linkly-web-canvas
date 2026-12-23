import { useEffect, useMemo, useRef } from 'react';
import { CanvasDndProvider } from '../canvas/CanvasDndProvider';
import { canvasStore } from '../canvas/canvasStore';
import { resolveCreatableEntry } from '../canvas/createNode';
import { bindSurfaceSession, surfaceSessionStore } from '../canvas/surfaceSession';
import { useCanvasController } from '../canvas/useCanvasController';
import { viewStore } from '../canvas/viewStore';
import { defaultCodegenClient, type CodegenClient } from '../codeview/codegenClient';
import {
  detachErrorStore,
  detachInstance,
  extractDialogStore,
} from '../components/componentActions';
import { detachBlockReason, extractBlockReason } from '../components/componentModel';
import { ExtractComponentDialog } from '../components/ExtractComponentDialog';
import { ZipExportButton } from '../codeview/ZipExportButton';
import type { PaletteActions } from '../palette/Palette';
import type { PaletteSource } from '../palette/paletteSource';
import { useRuntimePaletteSource } from '../palette/runtimePaletteSource';
import {
  CanvasLoadState,
  SaveMessages,
  SaveStatus,
  usePersistenceState,
  type Persistence,
} from '../persistence';
import {
  bindInteractionStateToSelection,
  bindSelectionToDocument,
  selectionStore,
} from '../selection/selectionStore';
import { useEditorStore, useEditorStoreApi } from '../store';
import { CanvasArea } from './CanvasArea';
import { EditingAllowedContext, isEditingAllowed } from './editingAllowed';
import { ProjectIdContext } from './projectId';
import { installKeymap } from './keymap';
import { LeftPanel, type LeftPanelHandle } from './LeftPanel';
import { RightPanel } from './RightPanel';
import { TopBar } from './TopBar';
import { VersionBanner } from './VersionBanner';
import styles from './EditorShell.module.css';

/** Needs an <EditorStoreProvider> above it. */
export function EditorShell({
  paletteSource,
  persistence,
  codegenClient = defaultCodegenClient,
}: {
  /** Defaults to the palette the canvas runtime announces (the static list until then). */
  paletteSource?: PaletteSource;
  /** Shows the save status and holds the canvas until the project is loaded. */
  persistence?: Persistence | undefined;
  /** Makes the code tab's files and the zip. Defaults to the editor's code generator Worker. */
  codegenClient?: CodegenClient;
}) {
  const breakpoint = useEditorStore((state) => state.breakpoint);
  const setBreakpoint = useEditorStore((state) => state.setBreakpoint);
  const save = usePersistenceState(persistence);
  const editorStore = useEditorStoreApi();
  const runtimePaletteSource = useRuntimePaletteSource();
  const viewing = useEditorStore((state) => state.viewing !== null);
  // A past version is shown read-only: the same controls go off as while loading.
  const editingAllowed = isEditingAllowed(save) && !viewing;
  const controller = useCanvasController({
    editor: editorStore,
    canvas: canvasStore,
    view: viewStore,
    editingAllowed,
  });
  const leftPanel = useRef<LeftPanelHandle>(null);
  // Deleted or reloaded nodes, and nodes outside a new surface, leave the selection.
  useEffect(() => bindSelectionToDocument(selectionStore, editorStore), [editorStore]);
  // A state tab belongs to the node it was opened on.
  useEffect(() => bindInteractionStateToSelection(selectionStore, editorStore), [editorStore]);
  // The banner's delete message lasts until the next change.
  useEffect(() => {
    const unbind = bindSurfaceSession(surfaceSessionStore, editorStore);
    return () => {
      unbind();
      surfaceSessionStore.getState().setMessage(null);
      surfaceSessionStore.getState().setEntered([]);
    };
  }, [editorStore]);
  // A 분리 failure belongs to the selection it was made in, and to this editor.
  useEffect(() => {
    const unsubscribe = selectionStore.subscribe((state, previous) => {
      if (state.selected !== previous.selected) detachErrorStore.getState().clear();
    });
    return () => {
      unsubscribe();
      detachErrorStore.getState().clear();
    };
  }, []);

  // The editor's one keydown listener.
  useEffect(() => {
    const { commands } = controller;
    return installKeymap(window, () => ({
      togglePanel: () => leftPanel.current?.toggle(),
      undo: () => commands.undo(),
      redo: () => commands.redo(),
      zoomIn: () => commands.zoomIn(),
      zoomOut: () => commands.zoomOut(),
      zoomReset: () => commands.zoomReset(),
      zoomFit: () => commands.zoomFit(),
      delete: () => commands.deleteSelection(),
      nudge: ({ key, large }) => commands.nudge(key, large),
      duplicate: () => commands.duplicate(),
      editText: () => commands.activate(),
      escape: () => commands.escape(),
      // Same rules as the property panel's buttons; canEdit() also covers editing being off.
      extractComponent: () => {
        const { doc, getParent } = editorStore.getState();
        const { selected } = selectionStore.getState();
        if (extractBlockReason(doc, selected, getParent, commands.canEdit()) === null) {
          extractDialogStore.getState().open(selected);
        }
      },
      detachInstance: () => {
        const { doc, getParent } = editorStore.getState();
        const { selected } = selectionStore.getState();
        const id = selected.at(-1);
        if (
          selected.length === 1 &&
          id !== undefined &&
          detachBlockReason(doc, id, getParent, commands.canEdit()) === null
        ) {
          // A failure lands in detachErrorStore; the instance's section shows it.
          detachInstance(editorStore, selectionStore, id);
        }
      },
    }));
  }, [controller, editorStore]);

  const paletteActions = useMemo<PaletteActions>(
    () => ({
      canCreate: (entryId) =>
        resolveCreatableEntry(
          entryId,
          canvasStore.getState().palette,
          editorStore.getState().doc.components,
        ) !== null,
      insert: (entryId) => void controller.commands.insertFromPalette(entryId),
    }),
    [controller, editorStore],
  );

  return (
    <EditingAllowedContext value={editingAllowed}>
      <ProjectIdContext value={save?.projectId ?? null}>
        <CanvasDndProvider>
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
              actions={<ZipExportButton client={codegenClient} />}
            />
            <VersionBanner />
            <div className={styles.body}>
              <LeftPanel
                ref={leftPanel}
                paletteSource={paletteSource ?? runtimePaletteSource}
                paletteActions={paletteActions}
                persistence={persistence}
              />
              {save === null || save.phase === 'ready' ? (
                <CanvasArea breakpoint={breakpoint} controller={controller} />
              ) : (
                <CanvasLoadState phase={save.phase} onRetry={() => void persistence?.start()} />
              )}
              <RightPanel
                codegenClient={codegenClient}
                codeBlocked={save === null || save.phase === 'ready' ? null : save.phase}
              />
            </div>
            <ExtractComponentDialog />
          </div>
        </CanvasDndProvider>
      </ProjectIdContext>
    </EditingAllowedContext>
  );
}
