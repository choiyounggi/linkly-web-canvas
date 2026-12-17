import type { GeneratedFile, GeneratedPage } from './generate';
import { commentStyleFor, hashBody, normalizeNewlines, readHeader, stripBom } from './header';
import { mergePackageJson } from './package-json';
import type { GeneratedProject } from './project';

export interface WriteConflict {
  path: string;
  /**
   * `MODIFIED`: the body no longer matches its lc-hash. `NO_HEADER`: there is no lc-hash header.
   * `INVALID_JSON`: the package.json on disk is not a JSON object with dependency objects.
   */
  reason: 'MODIFIED' | 'NO_HEADER' | 'INVALID_JSON';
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
  return planFiles(page.files, readExisting);
}

export interface ProjectWritePlan extends WritePlan {
  /** Dependencies package.json already has at another version, kept as they are. */
  notes: string[];
}

/**
 * What to write for a generated project: planPageWrite's rules for every
 * file, and for `package.json` (kind `merged`): written when missing,
 * otherwise only the dependencies it lacks are added (other fields and key
 * order stay); one it has at another version is kept and noted. A
 * package.json that is not a JSON object is an `INVALID_JSON` conflict.
 * `linkly.packs.json` (kind `replaced`) is written whenever its content
 * differs, edited by hand or not. A file the project no longer generates
 * (`linkly.packs.json` once the document pins no pack) is left on disk.
 */
export async function planProjectWrite(
  project: GeneratedProject,
  readExisting: (path: string) => string | undefined,
): Promise<ProjectWritePlan> {
  const notes: string[] = [];
  const plan = await planFiles(project.files, readExisting, notes);
  return { ...plan, notes };
}

async function planFiles(
  files: readonly GeneratedFile[],
  readExisting: (path: string) => string | undefined,
  notes: string[] = [],
): Promise<WritePlan> {
  const plan: WritePlan = { writes: [], unchanged: [], skipped: [], conflicts: [] };
  for (const file of files) {
    const existing = readExisting(file.path);
    if (existing === undefined) {
      plan.writes.push(file);
      continue;
    }
    if (file.kind === 'developer') {
      plan.skipped.push(file.path);
      continue;
    }
    if (file.kind === 'replaced') {
      // The tool owns this file: a hand edit is overwritten, not a conflict.
      if (normalizeNewlines(stripBom(existing)) === normalizeNewlines(file.content)) {
        plan.unchanged.push(file.path);
      } else {
        plan.writes.push(file);
      }
      continue;
    }
    if (file.kind === 'merged') {
      const merged = mergePackageJson(existing, file.content);
      if (merged.kind === 'invalid') {
        plan.conflicts.push({ path: file.path, reason: 'INVALID_JSON' });
        continue;
      }
      notes.push(...merged.notes);
      if (merged.kind === 'changed') plan.writes.push({ ...file, content: merged.content });
      else plan.unchanged.push(file.path);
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
