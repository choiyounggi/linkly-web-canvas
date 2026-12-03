import { defineComponent } from './define';
import type { ComponentManifest, ComponentPack, RegisteredComponent } from './types';

/** A valid manifest; `overrides` replaces top-level fields. */
export const manifest = (overrides: Partial<ComponentManifest> = {}): ComponentManifest => ({
  name: 'Button',
  category: '기본',
  importPath: '@/components/Button',
  props: {},
  style: { target: 'className' },
  defaultSize: { width: 'hug', height: 32 },
  canHaveChildren: false,
  ...overrides,
});

/** A stand-in component; the registry never calls it. */
export const fakeComponent = (name: string) => ({ displayName: name });

export const component = (
  name: string,
  overrides: Partial<ComponentManifest> = {},
): RegisteredComponent<{ displayName: string }> =>
  defineComponent(fakeComponent(name), manifest({ name, ...overrides }));

export const pack = (
  id: string,
  components: RegisteredComponent<{ displayName: string }>[] = [],
  overrides: Partial<ComponentPack<{ displayName: string }>> = {},
): ComponentPack<{ displayName: string }> => ({
  id,
  version: '1.0.0',
  components,
  dependencies: {},
  ...overrides,
});
