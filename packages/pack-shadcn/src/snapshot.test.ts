import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SHADCN_COMPONENT_NAMES, SHADCN_PACK_VERSION } from './index';

const SNAPSHOT = fileURLToPath(new URL('../snapshot/', import.meta.url));

/**
 * The pack version and the hash of SNAPSHOT.json's `files` it stands for. When
 * the hash changes, raise SHADCN_PACK_VERSION and write the new pair here.
 */
const PINNED = {
  version: '1.0.0',
  files: 'c888e6cb634d60a2de525a74a41d14f7adfd916a37955cd1a2c0d8edc00ba249',
};

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

interface Snapshot {
  cli: string;
  style: string;
  baseColor: string;
  fetched: string;
  files: Record<string, string>;
}
const snapshot = JSON.parse(readFileSync(`${SNAPSHOT}SNAPSHOT.json`, 'utf8')) as Snapshot;

/** Files whose content is not what `files` says: changed, missing or not listed. */
function mismatches(files: Record<string, string>): string[] {
  const onDisk = readdirSync(SNAPSHOT, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== 'SNAPSHOT.json')
    .map((entry) =>
      `${entry.parentPath}/${entry.name}`.replace(/\/+/g, '/').slice(SNAPSHOT.length),
    );
  return [...new Set([...onDisk, ...Object.keys(files)])]
    .filter(
      (file) => !onDisk.includes(file) || sha256(readFileSync(SNAPSHOT + file)) !== files[file],
    )
    .sort();
}

describe('snapshot/', () => {
  it('has exactly the files SNAPSHOT.json lists, with the hashes it lists', () => {
    expect(Object.keys(snapshot.files)).toHaveLength(14);
    expect(mismatches(snapshot.files)).toEqual([]);
    for (const name of SHADCN_COMPONENT_NAMES) {
      expect(snapshot.files).toHaveProperty([`components/ui/${name.toLowerCase()}.tsx`]);
    }
  });

  it('a wrong hash, an unlisted file and a missing file are all seen (error)', () => {
    const broken: Record<string, string> = {
      ...snapshot.files,
      'components/ui/button.tsx': '0'.repeat(64),
      'components/ui/gone.tsx': '0'.repeat(64),
    };
    delete broken['lib/utils.ts'];
    expect(mismatches(broken)).toEqual([
      'components/ui/button.tsx',
      'components/ui/gone.tsx',
      'lib/utils.ts',
    ]);
  });

  it('records the exact CLI version, style, base color and date', () => {
    expect(snapshot.cli).toMatch(/^shadcn@\d+\.\d+\.\d+$/);
    expect(snapshot.style).toBe('radix-nova');
    expect(snapshot.baseColor).toBe('neutral');
    expect(snapshot.fetched).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('the pack version is the one pinned to these files (boundary: any byte counts)', () => {
    expect({
      version: SHADCN_PACK_VERSION,
      files: sha256(JSON.stringify(snapshot.files)),
    }).toEqual(PINNED);
  });
});
