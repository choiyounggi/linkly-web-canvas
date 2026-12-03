import type { PACKAGE_NAME as IR_PACKAGE_NAME } from '@linkly/ir';

export const PACKAGE_NAME = '@linkly/style';

/** Name of the IR package style builds on (type-level link, M0 boundary check). */
export type IrPackageName = typeof IR_PACKAGE_NAME;

export { StyleError, type StyleErrorCode } from './errors';
export { cssVarName, tokensToCss } from './values';
export {
  BREAKPOINTS,
  compileDocumentCss,
  compileNodeCss,
  type CompileDocumentOptions,
  type CompileNodeOptions,
} from './compile';
