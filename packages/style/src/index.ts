import type { PACKAGE_NAME as IR_PACKAGE_NAME } from '@linkly/ir';

export const PACKAGE_NAME = '@linkly/style';

/** Name of the IR package style builds on (type-level link, M0 boundary check). */
export type IrPackageName = typeof IR_PACKAGE_NAME;

/**
 * Base CSS that the renderer and generated code both load before node rules,
 * so a node's width includes its padding and border.
 */
export const BASE_CSS = '*, *::before, *::after {\n  box-sizing: border-box;\n}\n';

export { StyleError, type StyleErrorCode } from './errors';
export { cssVarName, tokensToCss } from './values';
export {
  BREAKPOINTS,
  compileDocumentCss,
  compileNodeCss,
  type CompileDocumentOptions,
  type CompileNodeOptions,
} from './compile';
