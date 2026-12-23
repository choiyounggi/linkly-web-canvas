// Showing a past version read-only and coming back: what goes around the
// store's enterVersion and exitVersion. No React here.
import type { NodeId } from '@linkly/ir';
import { surfaceSessionStore, type SurfaceEntry } from '../canvas/surfaceSession';
import type { Persistence, Version } from '../persistence';
import { selectionStore } from '../selection/selectionStore';
import type { EditorStore } from '../store';
import { EDIT_IN_PROGRESS, failureReason, type Failure } from './changeSetHistory';

export const VERSION_NOT_OPENED_UNSAVED = '저장이 끝나지 않아 버전을 열지 못했습니다';

/** What the editor had selected, and the way back out of a component original, before the version. */
const held = new WeakMap<
  EditorStore,
  { selected: readonly NodeId[]; entered: readonly SurfaceEntry[] }
>();

/** The number of the newest openVersion or cancelOpening: an opening with an older one is off. */
const latestOpening = new WeakMap<EditorStore, number>();
const nextOpening = (editor: EditorStore): number => {
  const next = (latestOpening.get(editor) ?? 0) + 1;
  latestOpening.set(editor, next);
  return next;
};

/** An openVersion still on its way shows nothing when it arrives. */
export function cancelOpening(editor: EditorStore): void {
  nextOpening(editor);
}

/**
 * Saves what is unsaved, reads the version's document and shows it. On a
 * failure the editor stays as it was. 'superseded': the version was closed,
 * another one opened or the opening cancelled meanwhile, so nothing was done.
 */
export async function openVersion(
  persistence: Persistence,
  editor: EditorStore,
  version: Version,
): Promise<{ ok: true } | Failure | 'superseded'> {
  const opening = nextOpening(editor);
  const superseded = () => latestOpening.get(editor) !== opening;
  const unsaved: Failure = { ok: false, reason: VERSION_NOT_OPENED_UNSAVED };
  const saved = await persistence.flush();
  if (superseded()) return 'superseded';
  if (!saved) return unsaved;
  let doc;
  try {
    doc = await persistence.getVersionDoc(version.id);
  } catch (error) {
    if (superseded()) return 'superseded';
    return { ok: false, reason: `버전을 열지 못했습니다(${failureReason(error)})` };
  }
  // Again: an edit may have come in while the version was on its way.
  const savedAgain = await persistence.flush();
  if (superseded()) return 'superseded';
  if (!savedAgain) return unsaved;
  if (editor.getState().viewing === null) {
    held.set(editor, {
      selected: selectionStore.getState().selected,
      entered: surfaceSessionStore.getState().entered,
    });
  }
  const { id, name, seq } = version;
  if (!editor.getState().enterVersion({ id, name, seq }, doc)) {
    return { ok: false, reason: EDIT_IN_PROGRESS };
  }
  return { ok: true };
}

/** Back to the edited document, with the selection it had when the version was opened. */
export function closeVersion(editor: EditorStore): void {
  cancelOpening(editor);
  if (!editor.getState().exitVersion()) return;
  const before = held.get(editor);
  held.delete(editor);
  if (before === undefined) return;
  const { interactionState } = editor.getState();
  surfaceSessionStore.getState().setEntered(before.entered);
  selectionStore.getState().select(before.selected, 'replace');
  // Selecting another node put it back to the base style (bindInteractionStateToSelection).
  if (interactionState !== null) editor.getState().setInteractionState(interactionState);
}
