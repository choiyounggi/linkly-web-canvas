import { useLayoutEffect, useState } from 'react';
import {
  selectionStore as defaultSelectionStore,
  type SelectionStore,
} from '../selection/selectionStore';
import type { EditorStore } from '../store';
import {
  createCanvasCommands,
  createGestureSlot,
  type CanvasCommands,
  type GestureSlot,
} from './canvasCommands';
import type { CanvasStore } from './canvasStore';
import type { RuntimeBridge } from './runtimeBridge';
import type { ViewStore } from './viewStore';

/** What the keymap, the palette and the canvas share for one editor. */
export interface CanvasController {
  commands: CanvasCommands;
  gesture: GestureSlot;
  /** CanvasArea keeps the bridge of the iframe it shows here. */
  bridge: { current: RuntimeBridge | null };
  /** useEditingAllowed() as of the last render; commands read it when called. */
  setEditingAllowed(allowed: boolean): void;
}

/** One controller per mount; `editingAllowed` is read at each command, not captured. */
export function useCanvasController({
  editor,
  canvas,
  view,
  editingAllowed,
  selection = defaultSelectionStore,
}: {
  editor: EditorStore;
  canvas: CanvasStore;
  view: ViewStore;
  editingAllowed: boolean;
  selection?: SelectionStore;
}): CanvasController {
  const [controller] = useState<CanvasController>(() => {
    let allowed = editingAllowed;
    const gesture = createGestureSlot();
    const bridge: CanvasController['bridge'] = { current: null };
    const commands = createCanvasCommands({
      editor,
      selection,
      canvas,
      view,
      gesture,
      getBridge: () => bridge.current,
      isEditingAllowed: () => allowed,
    });
    return {
      commands,
      gesture,
      bridge,
      setEditingAllowed(next) {
        allowed = next;
      },
    };
  });
  useLayoutEffect(() => controller.setEditingAllowed(editingAllowed), [controller, editingAllowed]);
  return controller;
}
