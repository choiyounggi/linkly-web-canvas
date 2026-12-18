// The pin check (T4.7): generateProject refuses a used pack the document does
// not pin, or pins at a version other than the registered one. Built-in packs
// and packs no node uses are not checked.
import { BUILTIN_PACK_ID, type CanvasDocument, type PackRef } from '@linkly/ir';
import {
  createRegistry,
  defineComponent,
  type ComponentPack,
  type Registry,
} from '@linkly/registry';
import { describe, expect, it } from 'vitest';
import { CodegenError, generateProject } from './index';
import { BUILTIN_PACK_IDS } from './project';
import { manifest, node, pack, pageDoc, pinRef } from './test-helpers';

/** An npm pack `id` at `version` with one component Chart from `<id>-lib`. */
const libPack = (id: string, version = '1.0.0'): ComponentPack => ({
  id,
  version,
  dependencies: { [`${id}-lib`]: '2.0.0' },
  components: [
    defineComponent(
      { displayName: 'Chart' },
      manifest({ name: 'Chart', importPath: `${id}-lib/Chart` }),
    ),
  ],
});

function registryOf(...packs: ComponentPack[]): Registry {
  const registry = createRegistry();
  for (const p of packs) registry.registerPack(p);
  return registry;
}

/** One page with a Chart of `lib` as node `c`, pinning `packs` (no `packs` field when undefined). */
function usingLib(packs: Record<string, PackRef> | undefined): CanvasDocument {
  const doc = pageDoc(['c'], [pack('c', 'Chart', {}, 'lib')]);
  if (packs === undefined) delete doc.packs;
  else doc.packs = packs;
  return doc;
}

async function errorOf(promise: Promise<unknown>): Promise<CodegenError> {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(CodegenError);
  return error as CodegenError;
}

describe('generateProject: pin check', () => {
  it('generates a used pack pinned at its registered version', async () => {
    const project = await generateProject(usingLib({ lib: pinRef('1.0.0') }), {
      registry: registryOf(libPack('lib')),
    });
    const pkg = project.files.find((f) => f.path === 'package.json')?.content ?? '';
    expect(JSON.parse(pkg).dependencies['lib-lib']).toBe('2.0.0');
  });

  it('refuses a used pack the document does not pin, naming the node and the pack (error)', async () => {
    const error = await errorOf(
      generateProject(usingLib(undefined), { registry: registryOf(libPack('lib')) }),
    );
    expect(error.code).toBe('PACK_NOT_PINNED');
    expect(error.nodeId).toBe('c');
    expect(error.message).toBe('PACK_NOT_PINNED: node c uses pack lib: not pinned');
  });

  it('refuses a used pack when only other packs are pinned (error)', async () => {
    const error = await errorOf(
      generateProject(usingLib({ other: pinRef() }), { registry: registryOf(libPack('lib')) }),
    );
    expect(error.code).toBe('PACK_NOT_PINNED');
    expect(error.message).toContain('pack lib: not pinned');
  });

  it('refuses a pin whose version is not the registered one, with both versions (error)', async () => {
    const error = await errorOf(
      generateProject(usingLib({ lib: pinRef('1.0.0') }), {
        registry: registryOf(libPack('lib', '2.0.0')),
      }),
    );
    expect(error.code).toBe('PACK_NOT_PINNED');
    expect(error.nodeId).toBe('c');
    expect(error.message).toBe(
      'PACK_NOT_PINNED: node c uses pack lib: pinned 1.0.0 but registered 2.0.0',
    );
  });

  it('refuses a pin that is only the start of the registered version, or the other way round (error)', async () => {
    for (const [pinned, registered] of [
      ['7.3.1', '7.3.11'],
      ['7.3.11', '7.3.1'],
      ['1.0.0', '1.0.0-beta.1'],
    ] as const) {
      const error = await errorOf(
        generateProject(usingLib({ lib: pinRef(pinned) }), {
          registry: registryOf(libPack('lib', registered)),
        }),
      );
      expect(error.code).toBe('PACK_NOT_PINNED');
      expect(error.message).toBe(
        `PACK_NOT_PINNED: node c uses pack lib: pinned ${pinned} but registered ${registered}`,
      );
    }
  });

  it('refuses a pack used only inside a local component, naming the node in it (error)', async () => {
    const doc = pageDoc(
      ['i'],
      [
        node('i', {
          kind: 'instance',
          component: { source: 'local', id: 'c1' },
          layout: { mode: 'none' },
        }),
        node('c1_root', { children: ['chart'] }),
        pack('chart', 'Chart', {}, 'lib'),
      ],
      { packs: {} },
    );
    doc.components = { c1: { id: 'c1', name: 'Box', root: 'c1_root', props: [] } };
    const error = await errorOf(generateProject(doc, { registry: registryOf(libPack('lib')) }));
    expect(error.code).toBe('PACK_NOT_PINNED');
    expect(error.nodeId).toBe('chart');
  });

  it('does not check a registered pack no node uses (boundary)', async () => {
    const doc = pageDoc(
      ['t'],
      [node('t', { kind: 'text', text: '안녕', layout: { mode: 'none' } })],
    );
    expect(doc.packs).toBeUndefined();
    const project = await generateProject(doc, {
      registry: registryOf(libPack('lib'), libPack('old', '9.9.9')),
    });
    expect(project.files.map((f) => f.path)).toContain('src/App.tsx');
  });

  it('does not check a built-in pack: ui-kit needs no pin (boundary)', async () => {
    expect([...BUILTIN_PACK_IDS]).toEqual([BUILTIN_PACK_ID]);
    const builtin: ComponentPack = { ...libPack(BUILTIN_PACK_ID), dependencies: {} };
    const doc = pageDoc(['c'], [pack('c', 'Chart', {}, BUILTIN_PACK_ID)]);
    expect(doc.packs).toBeUndefined();
    const project = await generateProject(doc, { registry: registryOf(builtin) });
    expect(project.files.map((f) => f.path)).not.toContain('linkly.packs.json');
  });
});
