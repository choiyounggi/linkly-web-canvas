import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SOURCE_LIMITS,
  extractZip,
  isSymlink,
  safeEntryPath,
  type SourceLimits,
  ZipRejected,
  type ZipProblem,
} from './extract';
import { listTree, makeTestRoot, rawZip, removeTestRoot, zipOf } from './test-zips';

const MIB = 1024 * 1024;

describe('safeEntryPath / isSymlink', () => {
  it('normalizes a safe relative name', () => {
    expect(safeEntryPath('kit/src/Button.tsx')).toBe('kit/src/Button.tsx');
    expect(safeEntryPath('kit/./a/../b.ts')).toBe('kit/b.ts');
    expect(safeEntryPath('kit/')).toBe('kit/');
  });

  it.each(['../x', 'a/../../x', '/etc/passwd', 'C:/x', 'c:x', 'a\\b', '..\\x', 'a\0b', '..'])(
    'refuses %j',
    (name) => {
      expect(safeEntryPath(name)).toBeUndefined();
    },
  );

  it('reads a link from the Unix mode in the high 16 bits only', () => {
    expect(isSymlink({ externalFileAttributes: (0o120777 << 16) >>> 0 })).toBe(true);
    expect(isSymlink({ externalFileAttributes: (0o100644 << 16) >>> 0 })).toBe(false);
    expect(isSymlink({ externalFileAttributes: 0 })).toBe(false);
  });
});

describe('extractZip', () => {
  let dest: string;

  beforeEach(async () => {
    dest = path.join(await makeTestRoot(), 'out');
    await mkdir(dest);
  });

  afterEach(async () => {
    await removeTestRoot(path.dirname(dest));
  });

  const rejection = async (
    bytes: Buffer,
    limits: SourceLimits = DEFAULT_SOURCE_LIMITS,
  ): Promise<ZipProblem> => {
    const error = await extractZip(bytes, dest, limits).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ZipRejected);
    return (error as ZipRejected).problem;
  };

  it('writes every file and folder and counts the files', async () => {
    const bytes = await zipOf({ 'a.txt': 'A', 'lib/': '', 'lib/b.ts': 'B', 'c/d/e.tsx': 'E' });
    expect(await extractZip(bytes, dest)).toEqual({ files: 3 });
    expect(await listTree(dest)).toEqual(['a.txt', 'c', 'c/d', 'c/d/e.tsx', 'lib', 'lib/b.ts']);
    expect(await readFile(path.join(dest, 'c/d/e.tsx'), 'utf8')).toBe('E');
  });

  it('strips one top folder shared by every entry', async () => {
    const bytes = await zipOf({ 'kit-main/': '', 'kit-main/a.ts': 'A', 'kit-main/src/b.ts': 'B' });
    expect(await extractZip(bytes, dest)).toEqual({ files: 2 });
    expect(await listTree(dest)).toEqual(['a.ts', 'src', 'src/b.ts']);
  });

  it('keeps the top folder when a file sits next to it, or when it is the only file', async () => {
    const mixed = await zipOf({ 'kit/a.ts': 'A', 'README.md': 'R' });
    expect(await extractZip(mixed, dest)).toEqual({ files: 2 });
    expect(await listTree(dest)).toEqual(['README.md', 'kit', 'kit/a.ts']);
  });

  it('keeps a single file at the top as it is', async () => {
    expect(await extractZip(await zipOf({ 'only.ts': 'x' }), dest)).toEqual({ files: 1 });
    expect(await listTree(dest)).toEqual(['only.ts']);
  });

  it('skips __MACOSX, .DS_Store, node_modules and .git at any depth before stripping', async () => {
    const bytes = await zipOf({
      'kit/a.ts': 'A',
      '__MACOSX/kit/._a.ts': 'x',
      'kit/.DS_Store': 'x',
      'kit/node_modules/dep/index.js': 'x',
      'kit/deep/.git/HEAD': 'x',
      'kit/deep/b.ts': 'B',
      '.DS_Store': 'x',
    });
    expect(await extractZip(bytes, dest)).toEqual({ files: 2 });
    expect(await listTree(dest)).toEqual(['a.ts', 'deep', 'deep/b.ts']);
  });

  it('returns 0 files for an empty zip', async () => {
    expect(await extractZip(await zipOf({}), dest)).toEqual({ files: 0 });
    expect(await listTree(dest)).toEqual([]);
  });

  it.each([
    ['zip slip', '../evil.ts'],
    ['nested zip slip', 'kit/../../evil.ts'],
    ['absolute path', '/evil.ts'],
    ['drive letter', 'C:/evil.ts'],
    ['backslash', 'kit\\evil.ts'],
  ])('refuses a %s entry and writes nothing', async (_label, name) => {
    const bytes = rawZip([
      { name: 'kit/ok.ts', data: 'ok' },
      { name, data: 'evil' },
    ]);
    expect(await rejection(bytes)).toEqual({ error: 'UNSAFE_ZIP_ENTRY', entry: name });
    expect(await listTree(dest)).toEqual([]);
  });

  it('refuses a symbolic link entry and writes nothing', async () => {
    const bytes = rawZip([
      { name: 'kit/ok.ts', data: 'ok' },
      { name: 'kit/link', data: '/etc/passwd', mode: 0o120777 },
    ]);
    expect(await rejection(bytes)).toEqual({ error: 'UNSAFE_ZIP_ENTRY', entry: 'kit/link' });
    expect(await listTree(dest)).toEqual([]);
  });

  it('refuses an unsafe entry even inside an ignored folder', async () => {
    const bytes = rawZip([{ name: 'node_modules/../../evil.ts', data: 'x' }]);
    expect(await rejection(bytes)).toEqual({
      error: 'UNSAFE_ZIP_ENTRY',
      entry: 'node_modules/../../evil.ts',
    });
  });

  it('refuses a zip over the compressed limit before reading it', async () => {
    const bytes = await zipOf({ 'a.ts': 'x' });
    const limits = { ...DEFAULT_SOURCE_LIMITS, compressedBytes: bytes.length - 1 };
    expect(await rejection(bytes, limits)).toEqual({
      error: 'SOURCE_TOO_LARGE',
      limit: 'compressed',
    });
  });

  it('accepts exactly the entry limit and refuses one more, writing nothing', async () => {
    const limits = { ...DEFAULT_SOURCE_LIMITS, entries: 3 };
    expect(await extractZip(await zipOf({ a: '1', b: '2', c: '3' }), dest, limits)).toEqual({
      files: 3,
    });
    const other = path.join(path.dirname(dest), 'other');
    await mkdir(other);
    dest = other;
    const four = await zipOf({ a: '1', b: '2', c: '3', d: '4' });
    expect(await rejection(four, limits)).toEqual({ error: 'SOURCE_TOO_LARGE', limit: 'entries' });
    expect(await listTree(dest)).toEqual([]);
  });

  it('accepts a file of exactly the file limit and refuses one byte more', async () => {
    const limits = { ...DEFAULT_SOURCE_LIMITS, fileBytes: 10 };
    expect(await extractZip(await zipOf({ a: 'x'.repeat(10) }), dest, limits)).toEqual({
      files: 1,
    });
    expect(await rejection(await zipOf({ b: 'x'.repeat(11) }), limits)).toEqual({
      error: 'SOURCE_TOO_LARGE',
      limit: 'file',
    });
  });

  it('refuses once the files together pass the total limit', async () => {
    const limits = { ...DEFAULT_SOURCE_LIMITS, totalBytes: 25, fileBytes: 10 };
    const bytes = await zipOf({ a: 'x'.repeat(10), b: 'x'.repeat(10), c: 'x'.repeat(6) });
    expect(await rejection(bytes, limits)).toEqual({ error: 'SOURCE_TOO_LARGE', limit: 'total' });
  });

  it('counts real bytes, not the sizes the headers claim', async () => {
    // Deflate shrinks 2 MiB of zeros to a few KiB; only the inflated bytes count.
    const bytes = await zipOf({ big: Buffer.alloc(2 * MIB) });
    expect(bytes.length).toBeLessThan(MIB / 4);
    const limits = { ...DEFAULT_SOURCE_LIMITS, fileBytes: MIB };
    expect(await rejection(bytes, limits)).toEqual({ error: 'SOURCE_TOO_LARGE', limit: 'file' });
  });

  it.each([
    ['not a zip', Buffer.from('hello, this is not a zip file')],
    ['no bytes', Buffer.alloc(0)],
  ])('refuses %s as INVALID_ZIP', async (_label, bytes) => {
    expect(await rejection(bytes)).toEqual({ error: 'INVALID_ZIP' });
  });

  it('refuses a zip whose deflate data is broken as INVALID_ZIP, naming the entry', async () => {
    const bytes = await zipOf({ 'a.ts': 'hello '.repeat(200) });
    // Local header: 30 bytes, then the name and extra field, then the compressed data.
    const start = 30 + bytes.readUInt16LE(26) + bytes.readUInt16LE(28);
    const size = bytes.readUInt32LE(18) || 8; // yazl may write the size after the data
    bytes.fill(0xff, start, start + Math.min(size, 8)); // 0b11 is no valid block type
    expect(await rejection(bytes)).toEqual({ error: 'INVALID_ZIP', entry: 'a.ts' });
  });

  it('refuses a path used twice, or as a file and a folder, naming the second entry', async () => {
    const twice = rawZip([{ name: 'a.ts' }, { name: 'a.ts' }]);
    expect(await rejection(twice)).toEqual({ error: 'INVALID_ZIP', entry: 'a.ts' });
    const fileFirst = rawZip([{ name: 'a' }, { name: 'a/b.ts' }]);
    expect(await rejection(fileFirst)).toEqual({ error: 'INVALID_ZIP', entry: 'a/b.ts' });
    const folderFirst = rawZip([{ name: 'a/b.ts' }, { name: 'a' }]);
    expect(await rejection(folderFirst)).toEqual({ error: 'INVALID_ZIP', entry: 'a' });
    const folderEntry = rawZip([{ name: 'a/' }, { name: 'a' }]);
    expect(await rejection(folderEntry)).toEqual({ error: 'INVALID_ZIP', entry: 'a' });
    expect(await listTree(dest)).toEqual([]);
  });

  it('keeps names that differ by more than case and normalization, as written', async () => {
    const bytes = rawZip([
      { name: 'Kit/A', data: '1' },
      { name: 'Kit/B.tsx', data: '2' },
      { name: 'Kit/a/', data: '' },
      { name: 'other/a.tsx', data: '3' },
    ]);
    // On a case-insensitive disk the file `Kit/A` and the folder `Kit/a/` would clash.
    expect(await rejection(bytes)).toEqual({ error: 'INVALID_ZIP', entry: 'Kit/a/' });
    const fine = rawZip([
      { name: 'Kit/A.tsx', data: '1' },
      { name: 'Kit/B.tsx', data: '2' },
      { name: 'other/a.tsx', data: '3' },
    ]);
    expect(await extractZip(fine, dest)).toEqual({ files: 3 });
    expect(await listTree(dest)).toEqual(['Kit', 'Kit/A.tsx', 'Kit/B.tsx', 'other', 'other/a.tsx']);
  });
});
