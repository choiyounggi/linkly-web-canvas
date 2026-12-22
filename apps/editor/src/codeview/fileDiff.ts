// Two generated projects compared file by file.
import { structuredPatch } from 'diff'; // jsdiff 9.0.0, published 2026-04-13
import type { CodeFile } from './protocol';

/** Unchanged lines shown around each change. */
export const CONTEXT_LINES = 3;

export interface DiffLine {
  /** hunk: a `@@ -1,4 +1,5 @@` line; note: `\ No newline at end of file`. */
  kind: 'hunk' | 'add' | 'remove' | 'same' | 'note';
  /** With its leading `+`, `-` or space. */
  text: string;
}

export interface FileDiff {
  path: string;
  status: 'added' | 'removed' | 'changed';
  /** The unified diff of a changed file; empty for the others. */
  lines: DiffLine[];
}

const LINE_KINDS: Record<string, DiffLine['kind']> = { '+': 'add', '-': 'remove', '\\': 'note' };

function diffLines(path: string, before: string, after: string): DiffLine[] {
  const { hunks } = structuredPatch(path, path, before, after, undefined, undefined, {
    context: CONTEXT_LINES,
  });
  return hunks.flatMap((hunk): DiffLine[] => [
    {
      kind: 'hunk',
      text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
    },
    ...hunk.lines.map((text) => ({ kind: LINE_KINDS[text[0] ?? ''] ?? 'same', text })),
  ]);
}

/** The files that differ, in path order; empty when the two projects are the same. */
export function diffFiles(before: readonly CodeFile[], after: readonly CodeFile[]): FileDiff[] {
  const old = new Map(before.map((file) => [file.path, file.content]));
  const now = new Map(after.map((file) => [file.path, file.content]));
  const out: FileDiff[] = [];
  for (const path of [...new Set([...old.keys(), ...now.keys()])].sort()) {
    const a = old.get(path);
    const b = now.get(path);
    if (a === b) continue;
    if (a === undefined) out.push({ path, status: 'added', lines: [] });
    else if (b === undefined) out.push({ path, status: 'removed', lines: [] });
    else out.push({ path, status: 'changed', lines: diffLines(path, a, b) });
  }
  return out;
}
