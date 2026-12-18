import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl, { type Entry, type ZipFile } from 'yauzl';

const MIB = 1024 * 1024;

export interface SourceLimits {
  /** Bytes of the zip itself (the request body). */
  compressedBytes: number;
  /** Bytes of all extracted files together. */
  totalBytes: number;
  /** Entries in the zip, ignored ones included. */
  entries: number;
  /** Bytes of one extracted file. */
  fileBytes: number;
}

export const DEFAULT_SOURCE_LIMITS: SourceLimits = {
  compressedBytes: 20 * MIB,
  totalBytes: 100 * MIB,
  entries: 5000,
  fileBytes: 10 * MIB,
};

export type SourceLimitName = 'compressed' | 'total' | 'entries' | 'file';

/** Why a zip was refused; the route turns it into a 4xx response. */
export type ZipProblem =
  | { error: 'INVALID_ZIP'; entry?: string }
  | { error: 'UNSAFE_ZIP_ENTRY'; entry: string }
  | { error: 'SOURCE_TOO_LARGE'; limit: SourceLimitName };

export class ZipRejected extends Error {
  constructor(
    readonly problem: ZipProblem,
    options?: ErrorOptions,
  ) {
    super(
      'entry' in problem && problem.entry !== undefined
        ? `${problem.error}: ${problem.entry}`
        : problem.error,
      options,
    );
  }
}

/** Folders skipped at any depth, and files skipped by name. */
const IGNORED_FOLDERS = new Set(['__MACOSX', 'node_modules', '.git']);
const IGNORED_FILES = new Set(['.DS_Store']);

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

/** The entry's name as stored, backslashes kept (strict), so the checks below see it. */
const entryName = (entry: Entry): string =>
  yauzl.getFileNameLowLevel(
    entry.generalPurposeBitFlag,
    entry.fileNameRaw,
    entry.extraFields,
    true,
  );

/**
 * The normalized `/`-separated path of a safe entry name, or undefined when
 * the name is unsafe: absolute (`/x`, `C:x`), holding `\` or NUL, or with a
 * `..` segment once normalized.
 */
export function safeEntryPath(name: string): string | undefined {
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return undefined;
  if (name.includes('\\') || name.includes('\0')) return undefined;
  const normalized = path.posix.normalize(name);
  if (normalized.split('/').includes('..')) return undefined;
  return normalized;
}

/** True when the entry's Unix mode (high 16 bits of the external attributes) is a symbolic link. */
export const isSymlink = (entry: Pick<Entry, 'externalFileAttributes'>): boolean =>
  ((entry.externalFileAttributes >>> 16) & S_IFMT) === S_IFLNK;

const isIgnored = (segments: readonly string[], isDirectory: boolean): boolean =>
  segments.some((segment, index) => {
    const last = index === segments.length - 1;
    if (IGNORED_FOLDERS.has(segment)) return !last || isDirectory;
    return last && !isDirectory && IGNORED_FILES.has(segment);
  });

interface Planned {
  entry: Entry;
  /** The entry's name in the zip, as written. */
  name: string;
  /** Segments below the destination, after the shared top folder is stripped. */
  segments: string[];
  isDirectory: boolean;
}

/** Reads every central-directory entry without touching its data. */
async function readEntries(zip: ZipFile): Promise<Entry[]> {
  const entries: Entry[] = [];
  try {
    for await (const entry of zip.eachEntry()) entries.push(entry);
  } catch (error) {
    throw new ZipRejected({ error: 'INVALID_ZIP' }, { cause: error });
  }
  return entries;
}

/**
 * Checks every name first, so an unsafe zip writes nothing; then drops ignored
 * entries and strips one top folder shared by all the rest (GitHub's
 * "Download ZIP" shape).
 */
function plan(entries: readonly Entry[], dest: string): Planned[] {
  const kept: Planned[] = [];
  for (const entry of entries) {
    const name = entryName(entry);
    const normalized = safeEntryPath(name);
    if (normalized === undefined || isSymlink(entry)) {
      throw new ZipRejected({ error: 'UNSAFE_ZIP_ENTRY', entry: name });
    }
    const resolved = path.resolve(dest, normalized);
    if (resolved !== dest && !resolved.startsWith(dest + path.sep)) {
      throw new ZipRejected({ error: 'UNSAFE_ZIP_ENTRY', entry: name });
    }
    const isDirectory = name.endsWith('/');
    const segments = normalized === '.' ? [] : normalized.split('/');
    if (segments.length === 0 || isIgnored(segments, isDirectory)) continue;
    kept.push({ entry, name, segments, isDirectory });
  }

  const top = kept[0]?.segments[0];
  const sharedTop =
    top !== undefined &&
    kept.every(
      (item) =>
        item.segments[0] === top &&
        (item.segments.length > 1 || (item.isDirectory && item.segments.length === 1)),
    );
  const planned = sharedTop
    ? kept
        .map((item) => ({ ...item, segments: item.segments.slice(1) }))
        .filter((item) => item.segments.length > 0)
    : kept;

  // A path used twice, or as both a file and a folder, cannot be written as one
  // tree. Keys ignore case and Unicode normalization (NFC vs NFD), as a
  // case-insensitive disk such as default APFS does; names on disk stay as written.
  const files = new Set<string>();
  const folders = new Set<string>();
  for (const item of planned) {
    const keys = item.segments.map((_, i) => pathKey(item.segments.slice(0, i + 1)));
    const key = keys[keys.length - 1] ?? '';
    const parents = keys.slice(0, -1);
    const clash =
      parents.some((parent) => files.has(parent)) ||
      files.has(key) ||
      (!item.isDirectory && folders.has(key));
    if (clash) throw new ZipRejected({ error: 'INVALID_ZIP', entry: item.name });
    for (const parent of parents) folders.add(parent);
    if (item.isDirectory) folders.add(key);
    else files.add(key);
  }
  return planned;
}

/** Comparison key of a path: NFC, lower case. */
const pathKey = (segments: readonly string[]): string =>
  segments.join('/').normalize('NFC').toLowerCase();

/**
 * Extracts `bytes` (a zip) into `dest`, an existing empty folder, and returns
 * how many files it wrote. Sizes are counted while the data streams, never
 * taken from the headers. On ZipRejected or any other error the caller
 * removes `dest`: it may hold part of the files.
 */
export async function extractZip(
  bytes: Buffer,
  dest: string,
  limits: SourceLimits = DEFAULT_SOURCE_LIMITS,
): Promise<{ files: number }> {
  if (bytes.length > limits.compressedBytes) {
    throw new ZipRejected({ error: 'SOURCE_TOO_LARGE', limit: 'compressed' });
  }
  let zip: ZipFile;
  try {
    zip = await yauzl.fromBufferPromise(bytes, {
      autoClose: false,
      decodeStrings: false,
      strictFileNames: true,
      validateEntrySizes: true,
    });
  } catch (error) {
    throw new ZipRejected({ error: 'INVALID_ZIP' }, { cause: error });
  }
  try {
    if (zip.entryCount > limits.entries) {
      throw new ZipRejected({ error: 'SOURCE_TOO_LARGE', limit: 'entries' });
    }
    const planned = plan(await readEntries(zip), dest);
    let total = 0;
    let files = 0;
    for (const item of planned) {
      const target = path.join(dest, ...item.segments);
      if (item.isDirectory) {
        await mkdir(target, { recursive: true });
        continue;
      }
      await mkdir(path.dirname(target), { recursive: true });
      let stream: Readable;
      try {
        stream = await zip.openReadStreamPromise(item.entry);
      } catch (error) {
        throw new ZipRejected(
          { error: 'INVALID_ZIP', entry: item.segments.join('/') },
          {
            cause: error,
          },
        );
      }
      let size = 0;
      let readFailed = false;
      stream.once('error', () => {
        readFailed = true;
      });
      try {
        await pipeline(
          stream,
          async function* count(source: AsyncIterable<Buffer>) {
            for await (const chunk of source) {
              size += chunk.length;
              total += chunk.length;
              if (size > limits.fileBytes) {
                throw new ZipRejected({ error: 'SOURCE_TOO_LARGE', limit: 'file' });
              }
              if (total > limits.totalBytes) {
                throw new ZipRejected({ error: 'SOURCE_TOO_LARGE', limit: 'total' });
              }
              yield chunk;
            }
          },
          createWriteStream(target, { flags: 'wx' }),
        );
      } catch (error) {
        if (error instanceof ZipRejected) throw error;
        // Bad deflate data or a size mismatch is the zip's fault; a write error is the disk's.
        if (readFailed) {
          throw new ZipRejected(
            { error: 'INVALID_ZIP', entry: item.segments.join('/') },
            {
              cause: error,
            },
          );
        }
        throw error;
      }
      files += 1;
    }
    return { files };
  } finally {
    zip.close();
  }
}
