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

/**
 * Saves what is unsaved, reads the version's document and shows it. On a
 * failure the editor stays as it was.
 */
export async function openVersion(
  persistence: Persistence,
  editor: EditorStore,
  version: Version,
): Promise<{ ok: true } | Failure> {
  const unsaved: Failure = { ok: false, reason: VERSION_NOT_OPENED_UNSAVED };
  if (!(await persistence.flush())) return unsaved;
  let doc;
  try {
    doc = await persistence.getVersionDoc(version.id);
  } catch (error) {
    return { ok: false, reason: `버전을 열지 못했습니다(${failureReason(error)})` };
  }
  // Again: an edit may have come in while the version was on its way.
  if (!(await persistence.flush())) return unsaved;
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
  if (!editor.getState().exitVersion()) return;
  const before = held.get(editor);
  held.delete(editor);
  if (before === undefined) return;
  surfaceSessionStore.getState().setEntered(before.entered);
  selectionStore.getState().select(before.selected, 'replace');
}
