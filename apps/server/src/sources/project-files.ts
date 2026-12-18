import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';

/**
 * Where a project's files live, shaped so object storage can replace the
 * disk later. `relDir` is a `/`-separated path inside the project.
 */
export interface ProjectFiles {
  /** Absolute folder holding the project's files (it may not exist yet). */
  root(projectId: string): string;
  /**
   * Swaps `fromDir` (from `tempDir`) in as `relDir` by rename. The old
   * `relDir`, if any, is moved aside first and put back if the swap fails.
   */
  replaceDir(projectId: string, relDir: string, fromDir: string): Promise<void>;
  /** Names of the folders directly inside `relDir`, sorted; [] when it does not exist. */
  list(projectId: string, relDir: string): Promise<string[]>;
  /** A new empty folder on the same disk as the project, for work before `replaceDir`. */
  tempDir(projectId: string): Promise<string>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for the UUID shape project ids have; anything else names no project. */
export const isProjectId = (value: string): boolean => UUID.test(value);

const isMissing = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';

/** Name of the work folder under the storage root; not a UUID, so never a project. */
const TEMP_FOLDER = '.tmp';

/**
 * `ProjectFiles` on local disk: `root/<projectId>/<relDir>`. Work folders sit
 * in `root/.tmp/<projectId>/`, outside the project, so nothing that reads the
 * project (component discovery) sees a half-written upload.
 */
export class DiskProjectFiles implements ProjectFiles {
  constructor(readonly storageRoot: string) {
    if (!path.isAbsolute(storageRoot)) {
      throw new TypeError(`project files root must be an absolute path, got "${storageRoot}"`);
    }
  }

  root(projectId: string): string {
    if (!isProjectId(projectId)) throw new TypeError(`invalid project id "${projectId}"`);
    return path.join(this.storageRoot, projectId.toLowerCase());
  }

  private dirPath(projectId: string, relDir: string): string {
    const root = this.root(projectId);
    const parts = relDir.split('/');
    if (relDir === '' || parts.some((part) => part === '' || part === '.' || part === '..')) {
      throw new TypeError(`invalid project folder "${relDir}"`);
    }
    if (relDir.includes('\\') || relDir.includes('\0')) {
      throw new TypeError(`invalid project folder "${relDir}"`);
    }
    return path.join(root, ...parts);
  }

  private tempRoot(projectId: string): string {
    if (!isProjectId(projectId)) throw new TypeError(`invalid project id "${projectId}"`);
    return path.join(this.storageRoot, TEMP_FOLDER, projectId.toLowerCase());
  }

  async tempDir(projectId: string): Promise<string> {
    const dir = path.join(this.tempRoot(projectId), randomUUID());
    await mkdir(dir, { recursive: true });
    return dir;
  }

  async list(projectId: string, relDir: string): Promise<string[]> {
    let entries;
    try {
      entries = await readdir(this.dirPath(projectId, relDir), { withFileTypes: true });
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  }

  async replaceDir(projectId: string, relDir: string, fromDir: string): Promise<void> {
    const target = this.dirPath(projectId, relDir);
    if (!path.isAbsolute(fromDir)) {
      throw new TypeError(`fromDir must be an absolute path, got "${fromDir}"`);
    }
    await mkdir(path.dirname(target), { recursive: true });
    await mkdir(this.tempRoot(projectId), { recursive: true });
    const aside = path.join(this.tempRoot(projectId), `${randomUUID()}.old`);
    let movedAside = true;
    try {
      await rename(target, aside);
    } catch (error) {
      if (!isMissing(error)) throw error;
      movedAside = false;
    }
    try {
      await rename(fromDir, target);
    } catch (error) {
      if (movedAside) await rename(aside, target);
      throw error;
    }
    // The new folder is in place; an old copy left behind only wastes disk.
    if (movedAside) await rm(aside, { recursive: true, force: true }).catch(() => undefined);
  }
}
