// The MUI adapter: what the pack builder installs and the pack data
// (`component: null`) it bundles and stores. Data only, no React.

import type { ComponentPack, PackAdapter } from '@linkly/registry';
import { manifests } from './manifests';
import { MUI_SOURCES } from './sources.generated';

/** Exact versions; the same ones are this package's devDependencies (checked by a test). */
export const MUI_VERSION = '7.3.11';
const INSTALL = {
  '@emotion/react': '11.14.0',
  '@emotion/styled': '11.14.1',
  '@mui/material': MUI_VERSION,
};

/** Palette order. */
export const MUI_COMPONENT_NAMES = [
  'Button',
  'TextField',
  'Select',
  'Checkbox',
  'Switch',
  'Card',
  'Table',
  'Dialog',
  'Tabs',
  'Chip',
] as const satisfies readonly (keyof typeof manifests)[];

/** Where exported projects (and the builder's work folder) get the wrappers. */
const DESIGN_DIR = 'src/design/';

const pack: ComponentPack<null> = {
  id: 'mui',
  version: MUI_VERSION,
  dependencies: { ...INSTALL },
  providers: [
    { importPath: '@mui/material/styles', exportName: 'ThemeProvider', themeProp: 'theme' },
  ],
  theme: {
    factory: { importPath: '@mui/material/styles', exportName: 'createTheme' },
    map: {
      'palette.primary.main': { token: 'color.primary', type: 'color' },
      'palette.secondary.main': { token: 'color.secondary', type: 'color' },
      'palette.error.main': { token: 'color.danger', type: 'color' },
      'palette.text.primary': { token: 'color.text', type: 'color' },
      'palette.background.default': { token: 'color.background', type: 'color' },
      'palette.background.paper': { token: 'color.surface', type: 'color' },
      'shape.borderRadius': { token: 'radius.md', type: 'number' },
      'typography.fontFamily': { token: 'font.body', type: 'string' },
      'typography.fontSize': { token: 'font.size.base', type: 'number' },
    },
  },
  // Wrappers only; a used one is copied as `src/design/mui/Mui<Name>.tsx`.
  source: {
    files: Object.fromEntries(
      Object.entries(MUI_SOURCES).map(([path, text]) => [`${DESIGN_DIR}${path}`, text]),
    ),
  },
  components: MUI_COMPONENT_NAMES.map((name) => ({ component: null, manifest: manifests[name] })),
};

export const muiAdapter: PackAdapter = {
  id: 'mui',
  adapterVersion: '0.1.0',
  install: { ...INSTALL },
  pack,
};

/** The MUI pack data (`muiAdapter.pack`). */
export const muiPackData: ComponentPack<null> = pack;
