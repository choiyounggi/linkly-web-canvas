import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PACK_FILES, type PackFile } from '@linkly/registry';

/**
 * Where built packs live, shaped like an object store so a bucket can replace
 * the disk. `key` is a `storageKey`; a pack is complete once `pack.json` exists.
 */
export interface PackStorage {
  has(key: string, file: PackFile): Promise<boolean>;
  read(key: string, file: PackFile): Promise<Buffer | undefined>;
  write(key: string, file: PackFile, bytes: Uint8Array): Promise<void>;
}

const FILES = new Set<string>(Object.values(PACK_FILES));

/** Why `key`/`file` cannot name a stored file, or undefined when they can. */
export function storagePathProblem(key: string, file: string): string | undefined {
  if (!FILES.has(file)) return `file ${JSON.stringify(file)} is not a pack file`;
  if (key === '' || key === '.' || key === '..') return `key ${JSON.stringify(key)} is not allowed`;
  let decoded: string;
  try {
    decoded = decodeURIComponent(key);
  } catch {
    return `key ${JSON.stringify(key)} is not URI-encoded`;
  }
  if (encodeURIComponent(decoded) !== key) {
    return `key ${JSON.stringify(key)} is not one encodeURIComponent result`;
  }
  return undefined;
}

const isMissing = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';

/** `PackStorage` on local disk: `root/<key>/<file>`. */
export class DiskPackStorage implements PackStorage {
  constructor(readonly root: string) {}

  private filePath(key: string, file: string): string {
    const problem = storagePathProblem(key, file);
    if (problem !== undefined) throw new Error(`invalid pack storage path: ${problem}`);
    return path.join(this.root, key, file);
  }

  async has(key: string, file: PackFile): Promise<boolean> {
    try {
      return (await stat(this.filePath(key, file))).isFile();
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  }

  async read(key: string, file: PackFile): Promise<Buffer | undefined> {
    try {
      return await readFile(this.filePath(key, file));
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  }

  /** Writes to a temporary name in the same folder, then renames: no half-written file is ever visible. */
  async write(key: string, file: PackFile, bytes: Uint8Array): Promise<void> {
    const target = this.filePath(key, file);
    await mkdir(path.dirname(target), { recursive: true });
    const temporary = path.join(path.dirname(target), `.${file}.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, bytes);
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }
}
