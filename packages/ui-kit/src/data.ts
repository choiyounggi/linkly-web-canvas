// The ui-kit pack as data only: manifests, sources and CSS, no React
// components. The editor's code generator (a Web Worker) imports this through
// `@linkly/ui-kit/data`; it must not pull in react or ./components
// (rule ui-kit-data-no-components). pack.ts fills in the components.

import type { ComponentPack } from '@linkly/registry';
import { manifests } from './manifests';
import { UI_KIT_SOURCES } from './sources.generated';
import { UI_KIT_CSS } from './styles';

/** Palette order. */
export const UI_KIT_COMPONENT_NAMES = [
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
] as const satisfies readonly (keyof typeof manifests)[];

/** Where exported projects get the ui-kit files; manifests import from `@/design/…`. */
const DESIGN_DIR = 'src/design/';

/** The first pack with `component: null` for each of the 12 components, in palette order. */
export const uiKitPackData: ComponentPack<null> = {
  id: '@linkly/ui-kit',
  version: '0.1.0',
  // The version codegen pins react at (BASE_DEPENDENCIES), which it uses instead of this.
  dependencies: { react: '19.3.1' },
  // Exported projects get the component sources (only the ones a page uses) and the CSS.
  source: {
    files: Object.fromEntries(
      Object.entries({ ...UI_KIT_SOURCES, 'ui-kit.css': UI_KIT_CSS }).map(([path, text]) => [
        `${DESIGN_DIR}${path}`,
        text,
      ]),
    ),
    globalCss: [`${DESIGN_DIR}ui-kit.css`],
  },
  components: UI_KIT_COMPONENT_NAMES.map((name) => ({
    component: null,
    manifest: manifests[name],
  })),
};
