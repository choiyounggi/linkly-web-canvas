import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  type DragStartEvent,
} from '@dnd-kit/core';
import { useState, type ReactNode } from 'react';
import type { PaletteDragData } from '../palette/Palette';
import styles from './CanvasOverlay.module.css';

/**
 * Lets palette items be dragged onto the canvas. Pointer only: Enter on an
 * item is the keyboard way (it inserts without dragging). The canvas overlay
 * listens with useDndMonitor and does the drop.
 */
export function CanvasDndProvider({ children }: { children: ReactNode }) {
  const sensors = useSensors(
    // 4px before a press becomes a drag, so a click or focus is never a drop.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
  );
  const [dragging, setDragging] = useState<PaletteDragData | null>(null);
  return (
    <DndContext
      sensors={sensors}
      onDragStart={(event: DragStartEvent) =>
        setDragging((event.active.data.current as PaletteDragData | undefined) ?? null)
      }
      onDragEnd={() => setDragging(null)}
      onDragCancel={() => setDragging(null)}
    >
      {children}
      <DragOverlay dropAnimation={null}>
        {dragging && (
          <div className={styles.dragGhost} data-testid="palette-drag-ghost">
            {dragging.name}
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}
