export const PACKAGE_NAME = '@linkly/ir';

export type * from './types';
export {
  breakpointSchema,
  componentDefSchema,
  componentRefSchema,
  documentSchema,
  interactionStateSchema,
  layoutSchema,
  nodeMetaPatchSchema,
  nodeMetaSchema,
  nodeSchema,
  opSchema,
  pageSchema,
  responsiveBreakpointSchema,
  sizeSchema,
  stylePatchSchema,
  styleSchema,
  tokenValueSchema,
  valueSchema,
} from './schema';
export { OP_ERROR_CODES, OpError, type OpErrorCode } from './errors';
export { createId, createSequentialIdGenerator, type IdGenerator } from './id';
export {
  collectSubtree,
  createEmptyDocument,
  findParent,
  tokenUsages,
  type CreateEmptyDocumentOptions,
  type TokenUsage,
} from './document';
export { applyOp, applyOps, type ApplyManyResult, type ApplyResult } from './ops';
export {
  isValidHandlerName,
  parseDocument,
  validateDocument,
  type ParseResult,
  type ValidationCode,
  type ValidationIssue,
} from './validate';
