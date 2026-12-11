import { describe, expect, it } from 'vitest';
import { defineComponent } from './define';
import { RegistryError } from './errors';
import { fakeComponent, manifest } from './test-helpers';
import type { ComponentManifest, PropSpec } from './types';

/** Calls defineComponent with an unchecked manifest and returns the RegistryError it throws. */
const rejection = (input: unknown): RegistryError => {
  try {
    defineComponent(fakeComponent('X'), input as ComponentManifest);
  } catch (error) {
    if (error instanceof RegistryError) return error;
    throw error;
  }
  throw new Error('expected defineComponent to throw');
};

const withProp = (spec: unknown, name = 'p'): unknown =>
  manifest({ props: { [name]: spec } as Record<string, PropSpec> });

describe('defineComponent', () => {
  it('returns the component and a copy of the manifest (the architecture example)', () => {
    const DataGrid = fakeComponent('DataGrid');
    const input: ComponentManifest = {
      name: 'DataGrid',
      label: '데이터 표',
      category: '데이터',
      importPath: '@/components/DataGrid',
      props: {
        rows: { type: 'data', shape: 'array' },
        dense: { type: 'boolean', default: false },
        size: { type: 'enum', options: ['sm', 'md', 'lg'], default: 'md' },
        onRowClick: { type: 'event', signature: '(row: Row) => void' },
      },
      slots: { toolbar: { allow: ['Button', 'Input'] } },
      style: { target: 'className' },
      defaultSize: { width: 'fill', height: 320 },
      canHaveChildren: false,
    };
    const result = defineComponent(DataGrid, input);
    expect(result.component).toBe(DataGrid);
    expect(result.manifest).toEqual(input);
    expect(result.manifest).not.toBe(input);
    expect(Object.isFrozen(result.manifest.props['size'])).toBe(true);
  });

  // One valid spec per PropSpec kind, with every optional field used.
  it.each<[PropSpec['type'], PropSpec]>([
    ['text', { type: 'text', default: '저장', multiline: true, label: '글자', description: 'd' }],
    ['enum', { type: 'enum', options: ['sm', 'md', 'lg'], default: 'md', label: '크기' }],
    ['boolean', { type: 'boolean', default: false }],
    ['number', { type: 'number', default: 5, min: 0, max: 10, step: 0.5 }],
    ['slot', { type: 'slot', allow: ['Button'] }],
    ['event', { type: 'event', signature: '() => void' }],
    [
      'data',
      { type: 'data', shape: 'array', fields: { id: 'number', name: 'string', ok: 'boolean' } },
    ],
  ])('accepts a valid %s prop', (type, spec) => {
    // An event prop's name is an IR event name.
    const name = type === 'event' ? 'onP' : 'p';
    expect(
      defineComponent(null, manifest({ props: { [name]: spec } })).manifest.props[name],
    ).toEqual(spec);
  });

  it.each<[PropSpec['type'], PropSpec]>([
    ['text', { type: 'text' }],
    ['enum', { type: 'enum', options: ['only'] }],
    ['boolean', { type: 'boolean' }],
    ['number', { type: 'number' }],
    ['slot', { type: 'slot' }],
    ['data', { type: 'data', shape: 'object' }],
  ])('accepts a %s prop with only the required fields', (_type, spec) => {
    expect(defineComponent(null, manifest({ props: { p: spec } })).manifest.props['p']).toEqual(
      spec,
    );
  });

  // Each row breaks one thing; the message must name the failing path.
  it.each<[string, unknown, string]>([
    ['text default not a string', withProp({ type: 'text', default: 1 }), 'props.p.default'],
    [
      'text multiline not a boolean',
      withProp({ type: 'text', multiline: 'yes' }),
      'props.p.multiline',
    ],
    ['enum without options', withProp({ type: 'enum', options: [] }), 'props.p.options'],
    ['enum duplicate options', withProp({ type: 'enum', options: ['a', 'a'] }), 'props.p.options'],
    [
      'enum default outside options',
      withProp({ type: 'enum', options: ['sm', 'md'], default: 'xl' }, 'size'),
      'props.size.default',
    ],
    [
      'boolean default not a boolean',
      withProp({ type: 'boolean', default: 'false' }),
      'props.p.default',
    ],
    [
      'number default below min',
      withProp({ type: 'number', min: 0, default: -1 }),
      'props.p.default',
    ],
    [
      'number default above max',
      withProp({ type: 'number', max: 10, default: 11 }),
      'props.p.default',
    ],
    ['number min above max', withProp({ type: 'number', min: 5, max: 1 }), 'props.p.min'],
    ['number step zero', withProp({ type: 'number', step: 0 }), 'props.p.step'],
    ['number default infinite', withProp({ type: 'number', default: Infinity }), 'props.p.default'],
    ['slot allow lowercase name', withProp({ type: 'slot', allow: ['button'] }), 'props.p.allow.0'],
    ['event without signature', withProp({ type: 'event' }), 'props.p.signature'],
    ['event blank signature', withProp({ type: 'event', signature: '  ' }), 'props.p.signature'],
    ['data unknown shape', withProp({ type: 'data', shape: 'map' }), 'props.p.shape'],
    [
      'data unknown field type',
      withProp({ type: 'data', shape: 'array', fields: { a: 'date' } }),
      'props.p.fields.a',
    ],
    ['unknown prop type', withProp({ type: 'color' }), 'props.p.type'],
    ['unknown key on a spec', withProp({ type: 'text', defualt: 'x' }), 'props.p'],
    ['label not a string', withProp({ type: 'text', label: 1 }), 'props.p.label'],
    ['prop name starting with a digit', withProp({ type: 'text' }, '1abc'), 'props.1abc'],
    ['prop name constructor', withProp({ type: 'text' }, 'constructor'), 'props.constructor'],
    ['prop name prototype', withProp({ type: 'text' }, 'prototype'), 'props.prototype'],
    ['prop name with a dash', withProp({ type: 'text' }, 'aria-label'), 'props.aria-label'],
    ['lowercase component name', manifest({ name: 'button' }), 'name'],
    ['empty component name', manifest({ name: '' }), 'name'],
    ['blank category', manifest({ category: ' ' }), 'category'],
    ['blank label', manifest({ label: '  ' }), 'label'],
    ['manifest label not a string', { ...manifest(), label: 1 }, 'label'],
    ['empty importPath', manifest({ importPath: '' }), 'importPath'],
    ['exportName not an identifier', manifest({ exportName: 'default export' }), 'exportName'],
    ['unknown style target', { ...manifest(), style: { target: 'tailwind' } }, 'style.target'],
    [
      'bad default width',
      { ...manifest(), defaultSize: { width: '50px', height: 1 } },
      'defaultSize.width',
    ],
    ['canHaveChildren missing', { ...manifest(), canHaveChildren: undefined }, 'canHaveChildren'],
    ['slot name not an identifier', manifest({ slots: { 'tool bar': {} } }), 'slots.tool bar'],
    ['unknown manifest key', { ...manifest(), lable: 'x' }, '(root)'],
  ])('rejects %s with INVALID_MANIFEST naming the path', (_case, input, path) => {
    const error = rejection(input);
    expect(error.code).toBe('INVALID_MANIFEST');
    expect(error.message).toContain(`${path}:`);
  });

  it('rejects an unknown key at the manifest top level and inside a PropSpec, naming key and path', () => {
    const top = rejection({ ...manifest(), lable: 'x' });
    expect(top.code).toBe('INVALID_MANIFEST');
    expect(top.message).toMatch(/\(root\): .*"lable"/);
    const inSpec = rejection(withProp({ type: 'number', mni: 0 }, 'count'));
    expect(inSpec.code).toBe('INVALID_MANIFEST');
    expect(inSpec.message).toMatch(/props\.count: .*"mni"/);
  });

  it('rejects a name that is both a prop and a slot, naming slots.<name>', () => {
    const error = rejection(
      manifest({ props: { header: { type: 'text' } }, slots: { header: {}, footer: {} } }),
    );
    expect(error.code).toBe('INVALID_MANIFEST');
    expect(error.message).toBe('INVALID_MANIFEST: slots.header: "header" is also a prop');
  });

  describe('fieldsFrom', () => {
    const columns: PropSpec = {
      type: 'data',
      shape: 'array',
      fields: { key: 'string', header: 'string' },
    };
    const withRows = (rows: unknown, extra: Record<string, unknown> = {}): unknown =>
      manifest({ props: { columns, rows, ...extra } as Record<string, PropSpec> });

    it('accepts an array data prop whose fields have key: string', () => {
      const rows: PropSpec = { type: 'data', shape: 'array', fieldsFrom: 'columns' };
      expect(defineComponent(null, withRows(rows) as ComponentManifest).manifest.props).toEqual({
        columns,
        rows,
      });
    });

    it.each<[string, unknown, string]>([
      [
        'a prop that does not exist',
        withRows({ type: 'data', shape: 'array', fieldsFrom: 'cols' }),
        '"cols" is not an array data prop of this component',
      ],
      [
        'the prop itself',
        withRows({ type: 'data', shape: 'array', fieldsFrom: 'rows' }),
        'names the prop itself',
      ],
      [
        'a data prop without key: string',
        withRows(
          { type: 'data', shape: 'array', fieldsFrom: 'list' },
          { list: { type: 'data', shape: 'array', fields: { key: 'number' } } },
        ),
        '"list" has no key: \'string\' field',
      ],
      [
        'an object data prop',
        withRows(
          { type: 'data', shape: 'array', fieldsFrom: 'one' },
          { one: { type: 'data', shape: 'object', fields: { key: 'string' } } },
        ),
        '"one" is not an array data prop of this component',
      ],
      [
        'a text prop',
        withRows(
          { type: 'data', shape: 'array', fieldsFrom: 'title' },
          { title: { type: 'text' } },
        ),
        '"title" is not an array data prop of this component',
      ],
    ])('rejects fieldsFrom naming %s', (_case, input, message) => {
      const error = rejection(input);
      expect(error.code).toBe('INVALID_MANIFEST');
      expect(error.message).toBe(`INVALID_MANIFEST: props.rows.fieldsFrom: ${message}`);
    });

    it('rejects an empty fieldsFrom as a prop name', () => {
      const error = rejection(withRows({ type: 'data', shape: 'array', fieldsFrom: '' }));
      expect(error.message).toContain('props.rows.fieldsFrom:');
    });
  });

  it('rejects an event prop not named on + a capital letter, as setEvent would', () => {
    const event: PropSpec = { type: 'event', signature: '() => void' };
    for (const name of ['click', 'on', 'onclick', 'on_click']) {
      const error = rejection(manifest({ props: { [name]: event } }));
      expect(error.code).toBe('INVALID_MANIFEST');
      expect(error.message).toBe(
        `INVALID_MANIFEST: props.${name}: an event prop is named on + a capital letter (onClick)`,
      );
    }
    const ok = defineComponent(null, manifest({ props: { onClick: event, onRowSelect: event } }));
    expect(Object.keys(ok.manifest.props)).toEqual(['onClick', 'onRowSelect']);
  });

  it('accepts props and slots with different names', () => {
    const input = manifest({ props: { title: { type: 'text' } }, slots: { header: {} } });
    expect(defineComponent(null, input).manifest.slots).toEqual({ header: {} });
  });

  it('rejects an own __proto__ prop that a plain record would silently drop', () => {
    const props = JSON.parse('{"__proto__": {"type": "text"}}') as unknown;
    const error = rejection({ ...manifest(), props });
    expect(error.code).toBe('INVALID_MANIFEST');
    expect(error.message).toContain('props.__proto__:');
  });

  it.each([null, undefined, 'Button', 42, []])('rejects a non-object manifest: %s', (input) => {
    expect(rejection(input).code).toBe('INVALID_MANIFEST');
  });

  it('lists every failing path, not just the first', () => {
    const error = rejection({ ...manifest({ name: 'x' }), category: '' });
    expect(error.message).toContain('name:');
    expect(error.message).toContain('category:');
  });

  it('accepts boundary values: one-option enum, default on min and max, empty props', () => {
    const result = defineComponent(
      null,
      manifest({
        props: {
          one: { type: 'enum', options: ['only'], default: 'only' },
          low: { type: 'number', min: 0, max: 0, default: 0 },
        },
      }),
    );
    expect(Object.keys(result.manifest.props)).toEqual(['one', 'low']);
    expect(defineComponent(null, manifest()).manifest.props).toEqual({});
  });

  it('keeps the input manifest unfrozen and the result independent of it', () => {
    const input = manifest({ props: { label: { type: 'text', default: 'a' } } });
    const result = defineComponent(null, input);
    (input.props['label'] as { default?: string }).default = 'changed';
    expect(Object.isFrozen(input)).toBe(false);
    expect(result.manifest.props['label']).toEqual({ type: 'text', default: 'a' });
  });
});
