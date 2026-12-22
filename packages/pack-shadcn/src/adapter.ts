// The shadcn/ui adapter: what the pack builder installs and the pack data
// (`component: null`) it bundles and stores. Data only, no React. The
// component sources are the snapshot in this package, not a download.

import type { ComponentPack, PackAdapter } from '@linkly/registry';
import { manifests } from './manifests';
import { SHADCN_SOURCES } from './sources.generated';

/** Raise it whenever a file in snapshot/ changes (see src/snapshot.test.ts). */
export const SHADCN_PACK_VERSION = '1.0.0';

/** Published 2026-11-06, as are @tailwindcss/cli and @tailwindcss/postcss 4.3.5. */
export const TAILWIND_VERSION = '4.3.5';

/** What the component sources and the CSS import; this package's devDependencies too (a test compares). */
const RUNTIME = {
  'class-variance-authority': '0.7.1', // published 2024-11-26
  cn: '0.5.2', // published 2026-11-02
  'lucide-react': '1.88.0', // published 2026-12-05
  'radix-ui': '1.8.4', // published 2026-12-07
  tailwindcss: TAILWIND_VERSION,
  'tw-animate-css': '1.4.0', // published 2025-09-24
};

/** Palette order. */
export const SHADCN_COMPONENT_NAMES = [
  'Button',
  'Input',
  'Select',
  'Checkbox',
  'Switch',
  'Card',
  'Table',
  'Dialog',
  'Tabs',
  'Badge',
] as const satisfies readonly (keyof typeof manifests)[];

const CSS_ENTRY = 'src/styles/shadcn.css';

const pack: ComponentPack<null> = {
  id: 'shadcn',
  version: SHADCN_PACK_VERSION,
  dependencies: { ...RUNTIME, '@tailwindcss/postcss': TAILWIND_VERSION },
  cssVars: {
    '--primary': { token: 'color.primary', type: 'color' },
    '--secondary': { token: 'color.secondary', type: 'color' },
    '--destructive': { token: 'color.danger', type: 'color' },
    '--foreground': { token: 'color.text', type: 'color' },
    '--background': { token: 'color.background', type: 'color' },
    '--card': { token: 'color.surface', type: 'color' },
    '--popover': { token: 'color.surface', type: 'color' },
    '--radius': { token: 'radius.md', type: 'number' },
  },
  source: {
    files: SHADCN_SOURCES,
    always: ['src/lib/utils.ts', 'components.json', 'postcss.config.mjs'],
    globalCss: [CSS_ENTRY],
  },
  components: SHADCN_COMPONENT_NAMES.map((name) => ({
    component: null,
    manifest: manifests[name],
  })),
};

export const shadcnAdapter: PackAdapter = {
  id: 'shadcn',
  adapterVersion: '0.1.0',
  install: { ...RUNTIME, '@tailwindcss/cli': TAILWIND_VERSION },
  tailwind: { entry: CSS_ENTRY },
  pack,
};

/** The shadcn/ui pack data (`shadcnAdapter.pack`). */
export const shadcnPackData: ComponentPack<null> = pack;
