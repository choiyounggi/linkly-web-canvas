// Shared by this package's tests only.

import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ComponentManifest, PackAdapter } from '@linkly/registry';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * A scratch folder in the git-ignored `.claude/tmp` at the repo root, one per
 * test process; `cleanup` removes that folder only.
 */
export function scratchRoot(): { dir: string; make(): Promise<string>; cleanup(): Promise<void> } {
  const dir = path.join(
    repoRoot,
    '.claude/tmp/pack-builder-test',
    `${process.pid}-${randomUUID().slice(0, 8)}`,
  );
  return {
    dir,
    async make() {
      await mkdir(dir, { recursive: true });
      return dir;
    },
    async cleanup() {
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export const manifest = (overrides: Partial<ComponentManifest> = {}): ComponentManifest => ({
  name: 'Button',
  category: 'input',
  importPath: '@demo/ui',
  props: {},
  style: { target: 'style' },
  defaultSize: { width: 'hug', height: 'hug' },
  canHaveChildren: false,
  ...overrides,
});

export const testAdapter = (overrides: Partial<PackAdapter> = {}): PackAdapter => ({
  id: 'demo',
  adapterVersion: '0.1.0',
  install: { '@demo/ui': '1.2.3' },
  pack: {
    id: 'demo',
    version: '1.2.3',
    dependencies: { '@demo/ui': '1.2.3' },
    components: [{ component: null, manifest: manifest() }],
  },
  ...overrides,
});
