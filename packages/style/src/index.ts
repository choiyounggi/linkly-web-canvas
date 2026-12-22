import type { PACKAGE_NAME as IR_PACKAGE_NAME } from '@linkly/ir';

export const PACKAGE_NAME = '@linkly/style';

/** Name of the IR package style builds on (type-level link, M0 boundary check). */
export type IrPackageName = typeof IR_PACKAGE_NAME;

/**
 * Base CSS that the renderer and generated code both load before node rules,
 * so a node's width includes its padding and border, and the page around the
 * document is the same on the canvas and in the exported app: no body margin,
 * a white background and the system font stack.
 */
export const BASE_CSS = [
  '*, *::before, *::after {',
  '  box-sizing: border-box;',
  '}',
  '',
  'body {',
  '  margin: 0;',
  '  background: #fff;',
  "  font-family: system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;",
  '}',
  '',
].join('\n');

export { StyleError, type StyleErrorCode } from './errors';
export { cssVarName, tokensToCss, tokenValueToCss } from './values';
export {
  BREAKPOINTS,
  compileDocumentCss,
  compileNodeCss,
  type CompileDocumentOptions,
  type CompileNodeOptions,
} from './compile';
