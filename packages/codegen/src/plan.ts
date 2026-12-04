import type { GeneratedFile, GeneratedPage } from './generate';
import { commentStyleFor, hashBody, normalizeNewlines, readHeader, stripBom } from './header';

export interface WriteConflict {
  path: string;
  /** `MODIFIED`: the body no longer matches its lc-hash. `NO_HEADER`: there is no lc-hash header. */
  reason: 'MODIFIED' | 'NO_HEADER';
}

export interface WritePlan {
  /** Files to write, in the page's file order. */
  writes: GeneratedFile[];
  /** Generated files already on disk with the same content. */
  unchanged: string[];
  /** Developer files already on disk: never touched again. */
  skipped: string[];
  /** Generated files edited by hand: left alone. */
  conflicts: WriteConflict[];
}

/**
 * What to write for a generated page. `readExisting(path)` returns the file
 * on disk (same relative path as `GeneratedFile.path`) or undefined when
 * there is none; it is the only disk access, so this works for a browser
 * folder, a zip or Node alike. An error it throws rejects the plan.
 *
 * A generated file is written when it is missing, or when its header hash
 * still matches its body (nobody edited it) and its content differs. A
 * developer file is written only when missing.
 */
export async function planPageWrite(
  page: GeneratedPage,
  readExisting: (path: string) => string | undefined,
): Promise<WritePlan> {
  const plan: WritePlan = { writes: [], unchanged: [], skipped: [], conflicts: [] };
  for (const file of page.files) {
    const existing = readExisting(file.path);
    if (existing === undefined) {
      plan.writes.push(file);
      continue;
    }
    if (file.kind === 'developer') {
      plan.skipped.push(file.path);
      continue;
    }
    const header = readHeader(existing, commentStyleFor(file.path));
    if (header === undefined) {
      plan.conflicts.push({ path: file.path, reason: 'NO_HEADER' });
    } else if ((await hashBody(header.body)) !== header.hash) {
      plan.conflicts.push({ path: file.path, reason: 'MODIFIED' });
    } else if (normalizeNewlines(stripBom(existing)) === normalizeNewlines(file.content)) {
      plan.unchanged.push(file.path);
    } else {
      plan.writes.push(file);
    }
  }
  return plan;
}
