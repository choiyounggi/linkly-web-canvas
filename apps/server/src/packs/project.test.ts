import { packAdapterProblem, type RegisteredComponent } from '@linkly/registry';
import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  PROJECT_ADAPTER_VERSION,
  PROJECT_PACK_ID,
  projectAdapter,
  projectJobId,
  projectPackVersion,
  type ProjectPackDraft,
} from './project';

const component = (name: string): RegisteredComponent<null> => ({
  component: null,
  manifest: {
    name,
    category: 'acme',
    importPath: `@/vendor/acme/src/components/${name}`,
    props: { label: { type: 'text' } },
    style: { target: 'className' },
    defaultSize: { width: 'hug', height: 'hug' },
    canHaveChildren: false,
  },
});

const FILE = 'src/vendor/acme/src/components/Badge.tsx';
const draft = (overrides: Partial<ProjectPackDraft> = {}): ProjectPackDraft => ({
  components: [component('Badge')],
  files: { [FILE]: 'export const Badge = () => null;\n' },
  ranges: { clsx: '^2.1.0' },
  ...overrides,
});

describe('canonicalJson', () => {
  it('sorts object keys at every depth and keeps array order', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, 1], c: null } })).toBe(
      '{"a":{"c":null,"d":[2,1]},"b":1}',
    );
  });

  it('gives the same text for the same value written in another key order (boundary: empty)', () => {
    expect(canonicalJson({ x: 1, y: 2 })).toBe(canonicalJson({ y: 2, x: 1 }));
    expect(canonicalJson({})).toBe('{}');
  });
});

describe('projectPackVersion', () => {
  it('is 1.0.0-r<12 hex>, the same for the same content in any order', () => {
    const version = projectPackVersion(
      [component('B'), component('A')],
      { [FILE]: 'x' },
      { clsx: '2.1.1' },
    );
    expect(version).toMatch(/^1\.0\.0-r[0-9a-f]{12}$/);
    expect(
      projectPackVersion([component('A'), component('B')], { [FILE]: 'x' }, { clsx: '2.1.1' }),
    ).toBe(version);
  });

  it('changes when a manifest, a file or a dependency version changes', () => {
    const base = projectPackVersion([component('A')], { [FILE]: 'x' }, { clsx: '2.1.1' });
    expect(projectPackVersion([component('C')], { [FILE]: 'x' }, { clsx: '2.1.1' })).not.toBe(base);
    expect(projectPackVersion([component('A')], { [FILE]: 'y' }, { clsx: '2.1.1' })).not.toBe(base);
    expect(projectPackVersion([component('A')], { [FILE]: 'x' }, { clsx: '2.1.2' })).not.toBe(base);
  });
});

describe('projectAdapter', () => {
  it('builds a valid adapter: id project, adapter 0.1.0, exact install = dependencies, every file always', () => {
    const adapter = projectAdapter(draft(), { clsx: '2.1.1' });
    expect(packAdapterProblem(adapter)).toBeUndefined();
    expect(adapter).toMatchObject({
      id: PROJECT_PACK_ID,
      adapterVersion: PROJECT_ADAPTER_VERSION,
      install: { clsx: '2.1.1' },
      pack: {
        id: 'project',
        dependencies: { clsx: '2.1.1' },
        source: { files: { [FILE]: expect.any(String) }, always: [FILE] },
      },
    });
    expect(adapter.pack.version).toBe(
      projectPackVersion(draft().components, draft().files, { clsx: '2.1.1' }),
    );
  });

  it('a project pack without dependencies is valid too (boundary)', () => {
    const adapter = projectAdapter(draft({ ranges: {} }), {});
    expect(adapter.install).toEqual({});
    expect(packAdapterProblem(adapter)).toBeUndefined();
  });

  it('a range left in the dependencies makes the adapter invalid (error)', () => {
    expect(packAdapterProblem(projectAdapter(draft(), { clsx: '^2.1.0' }))).toContain(
      'must be an exact version',
    );
  });
});

describe('projectJobId', () => {
  it('is project-<lower-case id>-<16 hex>, equal for equal drafts and different otherwise', () => {
    const id = 'AAAAAAAA-0000-4000-8000-000000000000';
    const jobId = projectJobId(id, draft());
    expect(jobId).toMatch(/^project-aaaaaaaa-0000-4000-8000-000000000000-[0-9a-f]{16}$/);
    expect(projectJobId(id.toLowerCase(), draft())).toBe(jobId);
    expect(projectJobId(id, draft({ ranges: {} }))).not.toBe(jobId);
  });
});
