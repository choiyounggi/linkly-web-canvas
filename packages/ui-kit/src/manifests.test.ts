import {
  componentManifestSchema,
  createRegistry,
  isExactVersion,
  PRIORITY_CATEGORIES,
  RegistryError,
  type ComponentManifest,
} from '@linkly/registry';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, expectTypeOf, it } from 'vitest';
import * as entry from './index';
import type {
  ButtonProps,
  CardProps,
  CheckboxProps,
  HeadingProps,
  ImageProps,
  InputProps,
  LinkProps,
  ListProps,
  SelectProps,
  TableProps,
  TextareaProps,
  TextProps,
} from './index';
import { manifests } from './manifests';
import { uiKitPack } from './pack';

const NAMES = [
  'Card',
  'Text',
  'Heading',
  'Image',
  'Button',
  'Link',
  'Input',
  'Textarea',
  'Select',
  'Checkbox',
  'Table',
  'List',
];

/** Props built from the manifest's `default` values only. */
const defaultProps = (manifest: ComponentManifest): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(manifest.props).flatMap(([key, spec]) =>
      'default' in spec && spec.default !== undefined ? [[key, spec.default]] : [],
    ),
  );

/** `Component.prop` for every prop without a non-blank label. */
const unlabelledProps = (list: ComponentManifest[]): string[] =>
  list.flatMap((manifest) =>
    Object.entries(manifest.props)
      .filter(([, spec]) => (spec.label ?? '').trim() === '')
      .map(([name]) => `${manifest.name}.${name}`),
  );

describe('ui-kit manifests', () => {
  it.each(Object.values(manifests))('$name passes componentManifestSchema', (manifest) => {
    expect(componentManifestSchema.safeParse(manifest).success).toBe(true);
  });

  it('follows the shared manifest rules', () => {
    for (const manifest of Object.values(manifests) as ComponentManifest[]) {
      expect(manifest.importPath).toBe(`@/design/components/${manifest.name}`);
      expect(manifest.exportName).toBeUndefined();
      expect(manifest.style).toEqual({ target: 'className' });
      expect(manifest.label).toMatch(/[가-힣]/);
      expect(manifest.description).toMatch(/^[^\n]+$/);
      expect(manifest.canHaveChildren).toBe(manifest.name === 'Card');
    }
  });

  it('gives every prop of the 12 manifests a Korean label for the property panel', () => {
    const all = Object.values(manifests) as ComponentManifest[];
    expect(all).toHaveLength(12);
    expect(unlabelledProps(all)).toEqual([]);
    for (const manifest of all) {
      for (const spec of Object.values(manifest.props)) expect(spec.label).toMatch(/[가-힣]/);
    }
  });

  it('reports a prop whose label is missing or blank (error and boundary)', () => {
    const button = manifests.Button as ComponentManifest;
    const unlabelled = { ...button.props['label']! };
    delete unlabelled.label;
    const broken: ComponentManifest = {
      ...button,
      props: { ...button.props, label: unlabelled, size: { ...button.props['size']!, label: ' ' } },
    };
    expect(unlabelledProps([broken])).toEqual(['Button.label', 'Button.size']);
    expect(unlabelledProps([{ ...button, props: {} }])).toEqual([]);
  });

  // The property panel lists one component's props together: one name must not show twice.
  it('never gives two props of one component the same label', () => {
    const repeated = (Object.values(manifests) as ComponentManifest[]).flatMap((manifest) => {
      const labels = Object.values(manifest.props).map((spec) => spec.label);
      return labels
        .filter((label, index) => labels.indexOf(label) !== index)
        .map((label) => `${manifest.name}: ${label}`);
    });
    expect(repeated).toEqual([]);
  });

  // Same name, different meaning: Button/Input `type`, Textarea `rows` (줄 수) / Table `rows` (행).
  it('uses one label for one prop name across components (type and rows differ by meaning)', () => {
    const seen = new Map<string, Set<string>>();
    for (const manifest of Object.values(manifests) as ComponentManifest[]) {
      for (const [name, spec] of Object.entries(manifest.props)) {
        if (name === 'type' || name === 'rows') continue;
        seen.set(name, (seen.get(name) ?? new Set()).add(spec.label ?? ''));
      }
    }
    const mixed = [...seen].filter(([, labels]) => labels.size > 1).map(([name]) => name);
    expect(mixed).toEqual([]);
    expect(seen.get('label')).toEqual(new Set(['라벨']));
    expect(seen.get('disabled')).toEqual(new Set(['사용 안 함']));
  });

  it('manifest names == component exports == the 12 planned names, in pack order', () => {
    const components = Object.entries(entry)
      .filter(([key, value]) => typeof value === 'function' && /^[A-Z]/.test(key))
      .map(([key]) => key);
    expect(Object.keys(manifests)).toEqual(NAMES);
    expect(Object.values(manifests).map((m) => m.name)).toEqual(NAMES);
    expect(components.sort()).toEqual([...NAMES].sort());
    expect(uiKitPack.components.map((c) => c.manifest.name)).toEqual(NAMES);
    for (const { component, manifest } of uiKitPack.components) {
      expect(component).toBe((entry as Record<string, unknown>)[manifest.name]);
    }
  });

  it('every manifest prop is a prop of its component (type level)', () => {
    expectTypeOf<keyof typeof manifests.Card.props>().toExtend<keyof CardProps>();
    expectTypeOf<keyof typeof manifests.Text.props>().toExtend<keyof TextProps>();
    expectTypeOf<keyof typeof manifests.Heading.props>().toExtend<keyof HeadingProps>();
    expectTypeOf<keyof typeof manifests.Image.props>().toExtend<keyof ImageProps>();
    expectTypeOf<keyof typeof manifests.Button.props>().toExtend<keyof ButtonProps>();
    expectTypeOf<keyof typeof manifests.Link.props>().toExtend<keyof LinkProps>();
    expectTypeOf<keyof typeof manifests.Input.props>().toExtend<keyof InputProps>();
    expectTypeOf<keyof typeof manifests.Textarea.props>().toExtend<keyof TextareaProps>();
    expectTypeOf<keyof typeof manifests.Select.props>().toExtend<keyof SelectProps>();
    expectTypeOf<keyof typeof manifests.Checkbox.props>().toExtend<keyof CheckboxProps>();
    expectTypeOf<keyof typeof manifests.Table.props>().toExtend<keyof TableProps>();
    expectTypeOf<keyof typeof manifests.List.props>().toExtend<keyof ListProps>();
    expect(Object.keys(manifests.Button.props)).toContain('onClick');
  });

  it.each(uiKitPack.components.map((c) => [c.manifest.name, c] as const))(
    '%s: manifest defaults render the same markup as no props at all',
    (_name, { component, manifest }) => {
      const C = component as ComponentType<Record<string, unknown>>;
      const withDefaults = renderToStaticMarkup(createElement(C, defaultProps(manifest)));
      expect(withDefaults).toBe(renderToStaticMarkup(createElement(C, {})));
    },
  );
});

describe('uiKitPack', () => {
  it('has the planned id, version and exact dependencies, and no providers or theme', () => {
    expect(uiKitPack.id).toBe('@linkly/ui-kit');
    expect(uiKitPack.version).toBe('0.1.0');
    expect(uiKitPack.dependencies).toEqual({ react: '19.3.1' });
    expect(isExactVersion(uiKitPack.dependencies['react']!)).toBe(true);
    expect(uiKitPack).not.toHaveProperty('providers');
    expect(uiKitPack).not.toHaveProperty('theme');
  });

  it('registers, and list() orders categories 레이아웃 → 기본 → 폼 → 데이터', () => {
    const registry = createRegistry();
    registry.registerPack(uiKitPack);
    const categories = registry.list().map((e) => e.manifest.category);
    expect([...new Set(categories)]).toEqual([...PRIORITY_CATEGORIES]);
    expect(registry.categories()).toEqual(['레이아웃', '기본', '폼', '데이터']);
    expect(registry.list()).toHaveLength(12);
    expect(registry.require({ pack: '@linkly/ui-kit', name: 'Button' }).component).toBe(
      entry.Button,
    );
  });

  it('rejects registering the same pack twice', () => {
    const registry = createRegistry();
    registry.registerPack(uiKitPack);
    expect(() => registry.registerPack(uiKitPack)).toThrow(RegistryError);
  });

  it('finds a component by its Korean label (boundary: search on label only)', () => {
    const registry = createRegistry();
    registry.registerPack(uiKitPack);
    expect(registry.list({ search: '버튼' }).map((e) => e.manifest.name)).toEqual(['Button']);
    expect(registry.list({ search: '없는이름' })).toEqual([]);
  });
});
