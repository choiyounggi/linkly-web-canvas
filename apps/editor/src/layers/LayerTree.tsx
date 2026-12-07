import type { CanvasDocument, CanvasNode, NodeId, Op } from '@linkly/ir';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { isEffectivelyHidden, isEffectivelyLocked, nodeLabel } from '../model/nodeModel';
import { selectionStore, useSelection } from '../selection/selectionStore';
import { useEditingAllowed } from '../shell/editingAllowed';
import { useEditorStoreApi } from '../store';
import { ChevronIcon, ComponentIcon, EyeIcon, LockIcon } from './icons';
import {
  computeLayerDrop,
  flattenTree,
  INDENT,
  ROW_HEIGHT,
  visibleRange,
  type LayerDrop,
  type LayerRow,
} from './treeModel';
import styles from './LayersPanel.module.css';

/** Pointer travel (px) before a press on a row becomes a drag. */
const DRAG_THRESHOLD = 4;
/** Longest layer name in characters (graphemes); longer input is cut. */
export const NAME_MAX_LENGTH = 64;
/** Used until the tree has been measured (and in jsdom, which has no layout). */
const FALLBACK_VIEWPORT = 600;

const graphemes = new Intl.Segmenter('ko', { granularity: 'grapheme' });

/** The first `max` characters as a person counts them: never half of an emoji. */
export function cutToGraphemes(text: string, max: number): string {
  let end = 0;
  let count = 0;
  for (const { index, segment } of graphemes.segment(text)) {
    if (count === max) break;
    end = index + segment.length;
    count++;
  }
  return text.slice(0, end);
}

interface Press {
  id: NodeId;
  pointerId: number;
  startY: number;
  active: boolean;
  drop: LayerDrop | null;
}

/**
 * The rows under root `rootId`, which has at least one child unless `rootRow`. With `rootRow`
 * (a component original) the root is the first row: it can be selected and renamed, never
 * dragged, hidden or locked. `focusInside` is kept true while DOM focus is in the tree, so the
 * panel can catch focus when the last row goes away.
 */
export function LayerTree({
  doc,
  rootId,
  focusInside,
  rootRow = false,
}: {
  doc: CanvasDocument;
  rootId: NodeId;
  focusInside: RefObject<boolean>;
  rootRow?: boolean;
}) {
  const editor = useEditorStoreApi();
  const editingAllowed = useEditingAllowed();
  const selected = useSelection((state) => state.selected);
  const hovered = useSelection((state) => state.hovered);

  const [collapsed, setCollapsed] = useState<ReadonlySet<NodeId>>(() => new Set());
  const [focusedId, setFocusedId] = useState<NodeId | null>(null);
  const [renamingId, setRenamingId] = useState<NodeId | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(FALLBACK_VIEWPORT);
  const [drag, setDrag] = useState<{ id: NodeId; drop: LayerDrop } | null>(null);
  const [revealTick, setRevealTick] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<NodeId, HTMLDivElement>());
  const press = useRef<Press | null>(null);
  /** The click that ends a drag must not change the selection. */
  const suppressClick = useRef(false);
  /** Set while this panel changes the selection, so it does not reveal its own change. */
  const selectingHere = useRef(false);
  const pendingFocus = useRef(false);
  const pendingReveal = useRef<NodeId | null>(null);
  const collapsedRef = useRef(collapsed);
  /** The row index DOM focus sat on at the last commit: where focus goes if that row vanishes. */
  const lastFocusIndex = useRef(0);

  const rows = useMemo(
    () => flattenTree(doc, rootId, collapsed, { rootRow }),
    [doc, rootId, collapsed, rootRow],
  );
  const rowIndex = useMemo(() => new Map(rows.map((row, index) => [row.id, index])), [rows]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const primary = selected.at(-1) ?? null;

  // The one tabbable row: the focused one, else the primary selection, else the first.
  const tabId =
    focusedId !== null && rowIndex.has(focusedId)
      ? focusedId
      : primary !== null && rowIndex.has(primary)
        ? primary
        : (rows[0]?.id ?? null);

  useEffect(() => {
    collapsedRef.current = collapsed;
  }, [collapsed]);

  // Measure the scroll area; the fallback stands in until (or where) there is no ResizeObserver.
  useEffect(() => {
    const element = containerRef.current;
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (element.clientHeight > 0) setViewportHeight(element.clientHeight);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // A selection made elsewhere (the canvas): open its ancestors and bring its row into view.
  useEffect(
    () =>
      selectionStore.subscribe((state, previous) => {
        const next = state.selected.at(-1);
        if (selectingHere.current || next === undefined || next === previous.selected.at(-1)) {
          return;
        }
        const { getParent } = editor.getState();
        const open = new Set(collapsedRef.current);
        let changed = false;
        for (let id = getParent(next); id !== undefined; id = getParent(id)) {
          changed = open.delete(id) || changed;
        }
        if (changed) setCollapsed(open);
        setFocusedId(next);
        pendingReveal.current = next;
        setRevealTick((tick) => tick + 1);
      }),
    [editor],
  );

  useEffect(() => {
    const id = pendingReveal.current;
    if (id === null) return;
    const index = rowIndex.get(id);
    if (index === undefined) return;
    pendingReveal.current = null;
    scrollToRow(index);
    // scrollToRow reads only refs and the measured height; the tick and rows decide when.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowIndex, revealTick]);

  // Keyboard moves and finished renames hand DOM focus to the row they leave focused.
  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    pendingFocus.current = false;
    if (tabId !== null) rowRefs.current.get(tabId)?.focus();
  });

  // The focused row went away (deleted, undone, folded away) and took focus to the page body:
  // focus the row now at its place, or the last row. Focus outside the tree is left alone.
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const active = document.activeElement;
    if (active !== null && container.contains(active)) {
      noteFocus(active);
      return;
    }
    if (!focusInside.current) return;
    focusRow(Math.min(lastFocusIndex.current, rows.length - 1));
  });

  // Escape cancels a drag wherever focus is.
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      endDrag(true);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
    // endDrag only touches refs and state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragging]);

  const dispatch = (op: Op) => editor.getState().dispatch(op);

  const select = (ids: readonly NodeId[], mode: 'replace' | 'toggle') => {
    selectingHere.current = true;
    try {
      selectionStore.getState().select(ids, mode);
    } finally {
      selectingHere.current = false;
    }
  };

  function scrollToRow(index: number) {
    const element = containerRef.current;
    if (element === null) return;
    const height = element.clientHeight || viewportHeight;
    const top = index * ROW_HEIGHT;
    let next = element.scrollTop;
    if (top < next) next = top;
    else if (top + ROW_HEIGHT > next + height) next = top + ROW_HEIGHT - height;
    if (next !== element.scrollTop) element.scrollTop = next;
    return element.scrollTop;
  }

  /** Remembers the index of the row holding `element`, which has focus. */
  function noteFocus(element: Element) {
    const id = element.closest<HTMLElement>('[data-node-id]')?.dataset['nodeId'];
    const index = id === undefined ? undefined : rowIndex.get(id);
    if (index !== undefined) lastFocusIndex.current = index;
  }

  const focusRow = (index: number) => {
    const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
    if (row === undefined) return;
    const top = scrollToRow(rowIndex.get(row.id)!);
    if (top !== undefined) setScrollTop(top);
    pendingFocus.current = true;
    setFocusedId(row.id);
  };

  const setExpanded = (id: NodeId, expanded: boolean) => {
    setCollapsed((current) => {
      if (current.has(id) !== expanded) return current;
      const next = new Set(current);
      if (expanded) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleMeta = (node: CanvasNode, flag: 'hidden' | 'locked') => {
    if (!editingAllowed || (rootRow && node.id === rootId)) return;
    const on = node.meta?.[flag] === true;
    dispatch({ t: 'setMeta', id: node.id, patch: { [flag]: on ? null : true } });
  };

  const startRename = (id: NodeId) => {
    if (editingAllowed) setRenamingId(id);
  };

  /** `refocus`: finished from the keyboard, so focus goes back to the row. */
  const finishRename = (node: CanvasNode, value: string | null, refocus: boolean) => {
    setRenamingId(null);
    pendingFocus.current = refocus;
    if (value === null || !editingAllowed) return;
    const name = cutToGraphemes(value.trim(), NAME_MAX_LENGTH).trim();
    if (name === '') {
      if (node.meta?.name !== undefined)
        dispatch({ t: 'setMeta', id: node.id, patch: { name: null } });
      return;
    }
    if (name !== nodeLabel(node, doc.components)) {
      dispatch({ t: 'setMeta', id: node.id, patch: { name } });
    }
  };

  /** Alt+↑/↓: one place up or down among the siblings; nothing at either end. */
  const moveBy = (row: LayerRow, delta: -1 | 1) => {
    const index = row.index + delta;
    if (index < 0 || index >= row.siblingCount) return;
    dispatch({ t: 'move', id: row.id, parent: row.parentId, index });
    pendingFocus.current = true;
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const index = tabId === null ? undefined : rowIndex.get(tabId);
    const row = index === undefined ? undefined : rows[index];
    if (index === undefined || row === undefined || drag !== null) return;
    const node = doc.nodes[row.id];
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        if (event.altKey) {
          if (editingAllowed) moveBy(row, event.key === 'ArrowUp' ? -1 : 1);
        } else {
          focusRow(index + (event.key === 'ArrowUp' ? -1 : 1));
        }
        break;
      case 'ArrowRight':
        if (row.childCount === 0) break;
        if (row.expanded) focusRow(index + 1);
        else setExpanded(row.id, true);
        break;
      case 'ArrowLeft':
        if (row.expanded) setExpanded(row.id, false);
        else if (rowIndex.has(row.parentId)) focusRow(rowIndex.get(row.parentId)!);
        break;
      case 'Home':
        focusRow(0);
        break;
      case 'End':
        focusRow(rows.length - 1);
        break;
      case ' ':
        select([row.id], 'replace');
        break;
      case 'F2':
        if (node !== undefined) startRename(row.id);
        break;
      default:
        return;
    }
    // Handled here, so the canvas keymap leaves it alone.
    event.preventDefault();
  };

  const onRowClick = (event: ReactMouseEvent, row: LayerRow) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    setFocusedId(row.id);
    if (event.metaKey || event.ctrlKey) {
      select([row.id], 'toggle');
    } else if (event.shiftKey && primary !== null && rowIndex.has(primary)) {
      // From the primary selection to this row; the primary stays primary (last).
      const from = rowIndex.get(primary)!;
      const to = rowIndex.get(row.id)!;
      const [low, high] = from < to ? [from, to] : [to, from];
      const range = rows.slice(low, high + 1).map((r) => r.id);
      if (from < to) range.reverse();
      select(range, 'replace');
    } else {
      select([row.id], 'replace');
    }
  };

  const pointerY = (clientY: number) => {
    const element = containerRef.current;
    if (element === null) return clientY;
    return clientY - element.getBoundingClientRect().top + element.scrollTop;
  };

  function endDrag(cancelled: boolean) {
    const current = press.current;
    press.current = null;
    if (current === null) return;
    if (current.active) suppressClick.current = true;
    if (!cancelled && current.drop?.kind === 'move') {
      const { parent, index } = current.drop;
      dispatch({ t: 'move', id: current.id, parent, index });
    }
    setDrag(null);
  }

  const onRowPointerDown = (event: ReactPointerEvent<HTMLDivElement>, row: LayerRow) => {
    suppressClick.current = false;
    if (event.button !== 0 || !editingAllowed || renamingId !== null || row.root) return;
    // No pointer capture yet: it would retarget the name's dblclick (rename) to the row.
    press.current = {
      id: row.id,
      pointerId: event.pointerId,
      startY: event.clientY,
      active: false,
      drop: null,
    };
  };

  const onRowPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = press.current;
    if (current === null || current.pointerId !== event.pointerId) return;
    if ((event.buttons & 1) === 0) {
      // The button went up where no row heard it: that press is over.
      endDrag(true);
      return;
    }
    if (!current.active) {
      if (Math.abs(event.clientY - current.startY) <= DRAG_THRESHOLD) return;
      current.active = true;
      // Any row may get this move (the shared `press` finds the drag); capture on the dragged
      // row, which stays rendered while dragged, so the rest of the drag reaches it.
      rowRefs.current.get(current.id)?.setPointerCapture?.(event.pointerId);
    }
    const drop = computeLayerDrop(rows, current.id, pointerY(event.clientY), {
      getParent: editor.getState().getParent,
      canContain: (id) => {
        const mode = doc.nodes[id]?.layout.mode;
        return mode !== undefined && mode !== 'none';
      },
    });
    current.drop = drop;
    setDrag({ id: current.id, drop });
  };

  const onRowPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = press.current;
    if (current === null || current.pointerId !== event.pointerId) return;
    if (!current.active) {
      press.current = null;
      return;
    }
    endDrag(false);
  };

  const onRowPointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (press.current?.pointerId === event.pointerId) endDrag(true);
  };

  // Rows on screen plus overscan, and always the focused and dragged rows so
  // keyboard focus and pointer capture survive scrolling them away.
  const { start, end } = visibleRange(rows.length, scrollTop, viewportHeight);
  const shown = new Set<number>();
  for (let i = start; i < end; i++) shown.add(i);
  for (const id of [tabId, drag?.id]) {
    const index = id == null ? undefined : rowIndex.get(id);
    if (index !== undefined) shown.add(index);
  }
  const shownRows = [...shown].sort((a, b) => a - b);

  const { getParent } = editor.getState();
  const marker = drag?.drop.kind === 'move' ? drag.drop.marker : null;

  return (
    <div
      ref={containerRef}
      className={styles.tree}
      role="tree"
      aria-label="레이어"
      aria-multiselectable="true"
      data-keymap-scope="selection"
      data-drop={drag === null ? undefined : drag.drop.kind}
      onKeyDown={onKeyDown}
      onFocus={(event) => {
        focusInside.current = true;
        noteFocus(event.target);
      }}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        // A blur from a row being removed is not focus leaving: that row is no longer connected.
        if (next !== null || event.target.isConnected) focusInside.current = false;
      }}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
    >
      <div className={styles.content} style={{ height: rows.length * ROW_HEIGHT }}>
        {shownRows.map((index) => {
          const row = rows[index]!;
          const node = doc.nodes[row.id]!;
          const hidden = isEffectivelyHidden(doc.nodes, getParent, row.id);
          const locked = isEffectivelyLocked(doc.nodes, getParent, row.id);
          const selfHidden = node.meta?.hidden === true;
          const selfLocked = node.meta?.locked === true;
          const label = nodeLabel(node, doc.components);
          // A local instance has no child rows: its tree is the component's, edited elsewhere (T3.2).
          const component =
            node.component?.source === 'local' ? doc.components[node.component.id] : undefined;
          return (
            <div
              key={row.id}
              ref={(element) => {
                if (element) rowRefs.current.set(row.id, element);
                else rowRefs.current.delete(row.id);
              }}
              className={styles.row}
              style={{ top: index * ROW_HEIGHT, paddingLeft: row.depth * INDENT }}
              role="treeitem"
              aria-level={row.depth + 1}
              aria-setsize={row.siblingCount}
              aria-posinset={row.index + 1}
              aria-expanded={row.childCount > 0 ? row.expanded : undefined}
              aria-selected={selectedSet.has(row.id)}
              tabIndex={row.id === tabId ? 0 : -1}
              data-testid="layer-row"
              data-node-id={row.id}
              data-primary={row.id === primary || undefined}
              data-hovered={row.id === hovered || undefined}
              data-hidden={hidden || undefined}
              data-dragging={drag?.id === row.id || undefined}
              onClick={(event) => onRowClick(event, row)}
              onFocus={(event) => {
                if (event.target === event.currentTarget) setFocusedId(row.id);
              }}
              onPointerEnter={() => selectionStore.getState().setHovered(row.id)}
              onPointerLeave={() => selectionStore.getState().setHovered(null)}
              onPointerDown={(event) => onRowPointerDown(event, row)}
              onPointerMove={onRowPointerMove}
              onPointerUp={onRowPointerUp}
              onPointerCancel={onRowPointerCancel}
            >
              {row.childCount > 0 ? (
                <button
                  type="button"
                  className={styles.iconButton}
                  tabIndex={-1}
                  aria-label={row.expanded ? '접기' : '펼치기'}
                  onPointerDown={(event) => event.stopPropagation()}
                  onDoubleClick={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    setExpanded(row.id, !row.expanded);
                  }}
                >
                  <ChevronIcon open={row.expanded} />
                </button>
              ) : (
                <span className={styles.spacer} />
              )}
              {component !== undefined && (
                <span className={styles.componentIcon} data-testid="layer-component-icon">
                  <ComponentIcon />
                </span>
              )}
              {renamingId === row.id ? (
                <RenameInput
                  initial={label}
                  onDone={(value, refocus) => finishRename(node, value, refocus)}
                />
              ) : (
                <span
                  className={styles.name}
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    startRename(row.id);
                  }}
                >
                  {label}
                  {component !== undefined && component.name !== label && (
                    <span className={styles.componentName} data-testid="layer-component-name">
                      {' '}
                      {component.name}
                    </span>
                  )}
                </span>
              )}
              {locked && !selfLocked ? (
                <span className={styles.inheritedLock} title="상위 요소가 잠겨 있음">
                  <LockIcon open={false} />
                </span>
              ) : null}
              {/* The original's root is never hidden or locked: no toggles. */}
              {!row.root && (
                <>
                  <button
                    type="button"
                    className={styles.iconButton}
                    tabIndex={-1}
                    aria-label={selfHidden ? '보이기' : '숨기기'}
                    aria-pressed={selfHidden}
                    disabled={!editingAllowed}
                    data-on={selfHidden || undefined}
                    onPointerDown={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleMeta(node, 'hidden');
                    }}
                  >
                    <EyeIcon off={selfHidden} />
                  </button>
                  <button
                    type="button"
                    className={styles.iconButton}
                    tabIndex={-1}
                    aria-label={selfLocked ? '잠금 해제' : '잠그기'}
                    aria-pressed={selfLocked}
                    disabled={!editingAllowed}
                    data-on={selfLocked || undefined}
                    onPointerDown={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleMeta(node, 'locked');
                    }}
                  >
                    <LockIcon open={!selfLocked} />
                  </button>
                </>
              )}
            </div>
          );
        })}
        {marker === null ? null : (
          <div
            className={marker.kind === 'line' ? styles.dropLine : styles.dropInside}
            data-testid="layer-drop-indicator"
            data-kind={marker.kind}
            aria-hidden="true"
            style={
              marker.kind === 'line'
                ? { top: marker.top - 1, left: marker.depth * INDENT + 24 }
                : { top: marker.row * ROW_HEIGHT }
            }
          />
        )}
      </div>
    </div>
  );
}

/** The name field: focused with its text selected; Enter or leaving it commits, Escape cancels. */
function RenameInput({
  initial,
  onDone,
}: {
  initial: string;
  /** The typed value, or null when cancelled; `byKey` for Enter/Escape. Called once. */
  onDone: (value: string | null, byKey: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useLayoutEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (value: string | null, byKey: boolean) => {
    if (done.current) return;
    done.current = true;
    onDone(value, byKey);
  };
  return (
    <input
      ref={ref}
      className={styles.nameInput}
      aria-label="레이어 이름"
      defaultValue={initial}
      maxLength={NAME_MAX_LENGTH}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        // Typing is for the field: not for the tree's keys or the canvas keymap.
        event.stopPropagation();
        if (event.key === 'Enter') {
          event.preventDefault();
          finish(event.currentTarget.value, true);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          finish(null, true);
        }
      }}
      onBlur={(event) => finish(event.currentTarget.value, false)}
    />
  );
}
