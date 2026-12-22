import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DiskPackStorage } from '@linkly/pack-builder';
import { MUI_VERSION, muiAdapter } from '@linkly/pack-mui';
import { shadcnAdapter } from '@linkly/pack-shadcn';
import type { PackAdapter } from '@linkly/registry';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import { ADAPTER_LABELS, adapterLabel, assertPackAdapters, PACK_ADAPTERS } from './adapters';
import type { PackBuildQueue } from './queue';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
// Never written to: the list route reads no files.
const storage = new DiskPackStorage(path.join(repoRoot, '.claude/tmp/pack-adapters-test'));

const demo = (id: string): PackAdapter => ({
  id,
  adapterVersion: '0.2.0',
  install: { 'demo-ui': '1.0.0' },
  pack: {
    id,
    version: '1.0.0',
    dependencies: { 'demo-ui': '1.0.0' },
    components: [
      {
        component: null,
        manifest: {
          name: 'Box',
          category: 'layout',
          importPath: 'demo-ui',
          props: {},
          style: { target: 'style' },
          defaultSize: { width: 'hug', height: 'hug' },
          canHaveChildren: true,
        },
      },
    ],
  },
});

const queue: PackBuildQueue = {
  enqueue: async () => {},
  status: async () => undefined,
  close: async () => {},
};

describe('PACK_ADAPTERS', () => {
  it('holds the MUI and shadcn adapters under their ids, and every adapter passes the check', () => {
    expect([...PACK_ADAPTERS.keys()]).toEqual(['mui', 'shadcn']);
    expect(PACK_ADAPTERS.get('mui')).toBe(muiAdapter);
    expect(PACK_ADAPTERS.get('shadcn')).toBe(shadcnAdapter);
    expect(() => assertPackAdapters(PACK_ADAPTERS)).not.toThrow();
  });

  it('labels mui as MUI, shadcn as shadcn/ui and any other adapter by its id', () => {
    expect(ADAPTER_LABELS['mui']).toBe('MUI');
    expect(adapterLabel('shadcn')).toBe('shadcn/ui');
    expect(adapterLabel('mui')).toBe('MUI');
    expect(adapterLabel('@demo/ui')).toBe('@demo/ui');
    // Not a key of Object.prototype either.
    expect(adapterLabel('toString')).toBe('toString');
  });
});

describe('starting with adapters', () => {
  it('refuses an adapter that fails the schema, naming it', () => {
    const bad = { ...demo('broken-ui'), adapterVersion: '^1.0.0' };
    expect(() =>
      buildApp({ packAdapters: new Map([['broken-ui', bad]]), packStorage: storage }),
    ).toThrow(/pack adapter broken-ui is invalid: .*adapterVersion/);
  });

  it('refuses an adapter that installs a shared module', () => {
    const bad = demo('react-ui');
    bad.install = { ...bad.install, react: '19.3.1' };
    expect(() => assertPackAdapters(new Map([['react-ui', bad]]))).toThrow(
      /pack adapter react-ui is invalid: .*shared with the canvas/,
    );
  });

  it('refuses an adapter kept under a key that is not its id', () => {
    expect(() => assertPackAdapters(new Map([['other', demo('demo-ui')]]))).toThrow(
      'pack adapter other is kept under another id: its id is demo-ui',
    );
  });

  it('accepts an empty map', () => {
    expect(() => assertPackAdapters(new Map())).not.toThrow();
  });
});

describe('GET /packs/adapters', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('lists the built-in adapters with builds disabled (no queue)', async () => {
    app = buildApp({ packStorage: storage });
    const res = await app.inject({ method: 'GET', url: '/packs/adapters' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      adapters: [
        {
          id: 'mui',
          adapterVersion: muiAdapter.adapterVersion,
          version: MUI_VERSION,
          components: 10,
          label: 'MUI',
        },
        {
          id: 'shadcn',
          adapterVersion: '0.1.0',
          version: '1.0.0',
          components: 10,
          label: 'shadcn/ui',
        },
      ],
    });
    // Builds are what is disabled.
    const build = await app.inject({
      method: 'POST',
      url: '/packs/builds',
      payload: { adapter: 'mui' },
    });
    expect(build.statusCode).toBe(503);
  });

  it('lists injected adapters in id order, labelled by id when unlabelled, with a queue', async () => {
    app = buildApp({
      // Neither this order nor its reverse is id order, so only a real sort passes.
      packAdapters: new Map([
        ['mui', muiAdapter],
        ['@acme/ui', demo('@acme/ui')],
        ['zeta-ui', demo('zeta-ui')],
      ]),
      packStorage: storage,
      packQueue: queue,
    });
    const res = await app.inject({ method: 'GET', url: '/packs/adapters' });
    expect(res.statusCode).toBe(200);
    const { adapters } = res.json<{ adapters: { id: string; label: string }[] }>();
    expect(adapters.map((row) => [row.id, row.label])).toEqual([
      ['@acme/ui', '@acme/ui'],
      ['mui', 'MUI'],
      ['zeta-ui', 'zeta-ui'],
    ]);
    expect(adapters[0]).toEqual({
      id: '@acme/ui',
      adapterVersion: '0.2.0',
      version: '1.0.0',
      components: 1,
      label: '@acme/ui',
    });
  });

  it('answers { adapters: [] } for an empty adapter map', async () => {
    app = buildApp({ packAdapters: new Map(), packStorage: storage });
    const res = await app.inject({ method: 'GET', url: '/packs/adapters' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ adapters: [] });
  });
});
