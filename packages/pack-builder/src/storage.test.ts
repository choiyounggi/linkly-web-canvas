import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { PackFile } from '@linkly/registry';
import { afterEach, describe, expect, it } from 'vitest';
import { DiskPackStorage, storagePathProblem } from './storage';
import { scratchRoot } from './test-helpers';

const scratch = scratchRoot();
afterEach(() => scratch.cleanup());

const KEY = encodeURIComponent('@mui/material@7.3.4+0.1.0');

describe('DiskPackStorage', () => {
  it('writes root/<key>/<file> and reads it back', async () => {
    const storage = new DiskPackStorage(await scratch.make());
    expect(await storage.has(KEY, 'pack.js')).toBe(false);
    await storage.write(KEY, 'pack.js', Buffer.from('export {}'));
    expect(await storage.has(KEY, 'pack.js')).toBe(true);
    expect((await storage.read(KEY, 'pack.js'))?.toString()).toBe('export {}');
    expect(await readFile(path.join(scratch.dir, KEY, 'pack.js'), 'utf8')).toBe('export {}');
    // No temporary file is left next to it.
    expect(await readdir(path.join(scratch.dir, KEY))).toEqual(['pack.js']);
  });

  it('reads a missing file as undefined, even when the root does not exist yet', async () => {
    const storage = new DiskPackStorage(path.join(scratch.dir, 'never-made'));
    expect(await storage.read(KEY, 'pack.json')).toBeUndefined();
    expect(await storage.has(KEY, 'pack.json')).toBe(false);
  });

  it('overwrites an existing file with an empty one', async () => {
    const storage = new DiskPackStorage(await scratch.make());
    await storage.write(KEY, 'pack.css', Buffer.from('a{}'));
    await storage.write(KEY, 'pack.css', new Uint8Array());
    expect((await storage.read(KEY, 'pack.css'))?.length).toBe(0);
  });

  it.each([
    ['..', 'pack.js'],
    ['.', 'pack.js'],
    ['', 'pack.js'],
    ['a/../../etc', 'pack.js'],
    ['%2e%2e', 'pack.js'],
    ['%zz', 'pack.js'],
    [KEY, '../pack.js'],
    [KEY, 'passwd'],
  ])('refuses key %j with file %j (path escape)', async (key, file) => {
    const storage = new DiskPackStorage(await scratch.make());
    expect(storagePathProblem(key, file)).toBeDefined();
    await expect(storage.write(key, file as PackFile, Buffer.from('x'))).rejects.toThrow(
      'invalid pack storage path',
    );
    await expect(storage.read(key, file as PackFile)).rejects.toThrow('invalid pack storage path');
    expect(await readdir(scratch.dir)).toEqual([]);
  });

  it('accepts every encodeURIComponent result of a cache key', () => {
    expect(storagePathProblem(KEY, 'pack.json')).toBeUndefined();
    expect(storagePathProblem('react-error-boundary%406.1.6%2B0.1.0', 'pack.css')).toBeUndefined();
  });
});
