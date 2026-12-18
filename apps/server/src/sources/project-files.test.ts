import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DiskProjectFiles, isProjectId } from './project-files';
import { listTree, makeTestRoot, removeTestRoot } from './test-zips';

const PROJECT = '6f1c2a4e-1b2c-4d3e-8f90-0a1b2c3d4e5f';

describe('DiskProjectFiles', () => {
  let storage: string;
  let files: DiskProjectFiles;

  beforeEach(async () => {
    storage = await makeTestRoot();
    files = new DiskProjectFiles(storage);
  });

  afterEach(async () => {
    await removeTestRoot(storage);
  });

  /** A folder from tempDir holding `name` with `text`. */
  const prepared = async (name: string, text: string): Promise<string> => {
    const dir = await files.tempDir(PROJECT);
    await writeFile(path.join(dir, name), text);
    return dir;
  };

  it('keeps a project under root/<projectId>, its id lowercased', () => {
    expect(files.root(PROJECT)).toBe(path.join(storage, PROJECT));
    expect(files.root(PROJECT.toUpperCase())).toBe(path.join(storage, PROJECT));
  });

  it('accepts only UUID-shaped project ids', () => {
    expect(isProjectId(PROJECT)).toBe(true);
    expect(isProjectId('')).toBe(false);
    expect(isProjectId('../etc')).toBe(false);
    expect(isProjectId(`${PROJECT}/..`)).toBe(false);
    expect(() => files.root('not-a-uuid')).toThrow(TypeError);
  });

  it('refuses a relative storage root', () => {
    expect(() => new DiskProjectFiles('apps/server/.data/projects')).toThrow(
      'must be an absolute path',
    );
  });

  it('lists [] for a folder that does not exist yet', async () => {
    expect(await files.list(PROJECT, 'src/vendor')).toEqual([]);
  });

  it('lists only folders, sorted', async () => {
    const vendor = path.join(files.root(PROJECT), 'src', 'vendor');
    await mkdir(path.join(vendor, 'zeta'), { recursive: true });
    await mkdir(path.join(vendor, 'alpha'));
    await writeFile(path.join(vendor, 'note.txt'), 'x');
    expect(await files.list(PROJECT, 'src/vendor')).toEqual(['alpha', 'zeta']);
  });

  it.each(['', '..', 'src/../..', '/etc', 'src//vendor', 'src\\vendor', './src'])(
    'refuses the project folder %j',
    async (relDir) => {
      await expect(files.list(PROJECT, relDir)).rejects.toThrow('invalid project folder');
      await expect(files.replaceDir(PROJECT, relDir, storage)).rejects.toThrow(
        'invalid project folder',
      );
    },
  );

  it('makes temp folders outside the project folder, each one new', async () => {
    const a = await files.tempDir(PROJECT);
    const b = await files.tempDir(PROJECT);
    expect(a).not.toBe(b);
    expect(a.startsWith(files.root(PROJECT) + path.sep)).toBe(false);
    expect(await listTree(a)).toEqual([]);
  });

  it('puts a new folder in place when there was none', async () => {
    const from = await prepared('a.txt', 'new');
    await files.replaceDir(PROJECT, 'src/vendor/kit', from);
    expect(await listTree(path.join(files.root(PROJECT), 'src/vendor/kit'))).toEqual(['a.txt']);
    expect(await listTree(from)).toEqual([]);
  });

  it('replaces an existing folder and removes the old copy', async () => {
    await files.replaceDir(PROJECT, 'src/vendor/kit', await prepared('old.txt', 'old'));
    await files.replaceDir(PROJECT, 'src/vendor/kit', await prepared('new.txt', 'new'));
    const kit = path.join(files.root(PROJECT), 'src/vendor/kit');
    expect(await listTree(kit)).toEqual(['new.txt']);
    expect(await listTree(path.join(storage, '.tmp', PROJECT))).toEqual([]);
  });

  it('puts the old folder back when the new one cannot be moved in', async () => {
    await files.replaceDir(PROJECT, 'src/vendor/kit', await prepared('old.txt', 'old'));
    const missing = path.join(storage, 'no-such-folder');
    await expect(files.replaceDir(PROJECT, 'src/vendor/kit', missing)).rejects.toThrow('ENOENT');
    const kit = path.join(files.root(PROJECT), 'src/vendor/kit');
    expect(await readFile(path.join(kit, 'old.txt'), 'utf8')).toBe('old');
    expect(await listTree(path.join(storage, '.tmp', PROJECT))).toEqual([]);
  });

  it('refuses a relative fromDir', async () => {
    await expect(files.replaceDir(PROJECT, 'src/vendor/kit', 'relative')).rejects.toThrow(
      'fromDir must be an absolute path',
    );
  });
});
