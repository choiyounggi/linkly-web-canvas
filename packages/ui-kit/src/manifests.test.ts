import {
  componentManifestSchema,
  createRegistry,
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
  it('has the planned id, version and dependencies, and no providers or themeBridge', () => {
    expect(uiKitPack.id).toBe('@linkly/ui-kit');
    expect(uiKitPack.version).toBe('0.1.0');
    expect(uiKitPack.dependencies).toEqual({ react: '^19.0.0' });
    expect(uiKitPack).not.toHaveProperty('providers');
    expect(uiKitPack).not.toHaveProperty('themeBridge');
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
