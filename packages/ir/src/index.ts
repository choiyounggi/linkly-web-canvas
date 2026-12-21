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
  packRefSchema,
  pageSchema,
  responsiveBreakpointSchema,
  sizeSchema,
  stylePatchSchema,
  styleSchema,
  tokenValueSchema,
  valueSchema,
  variantDefSchema,
  variantStylesSchema,
} from './schema';
export { isVariantValue, styledAxes, variantStyleOf } from './variants';
export { OP_ERROR_CODES, OpError, type OpErrorCode } from './errors';
export { createId, createSequentialIdGenerator, type IdGenerator } from './id';
export {
  collectSubtree,
  createEmptyDocument,
  findParent,
  layoutAt,
  tokenUsages,
  type CreateEmptyDocumentOptions,
  type TokenUsage,
} from './document';
export { applyOp, applyOps, type ApplyManyResult, type ApplyResult } from './ops';
export { BUILTIN_PACK_ID, isExactVersion, PACK_ID_MAX } from './packs';
export {
  CHANGE_SET_IDLE_MS,
  clipEventLabel,
  EVENT_LABEL_MAX,
  groupChangeSets,
  isStructuralOp,
  opImpact,
  opTypesLabel,
  STRUCTURAL_OP_TYPES,
  type ChangeImpact,
  type ChangeSet,
  type OpLogEntry,
} from './changesets';
export {
  describeTokenUsages,
  isValidTokenName,
  TOKEN_NAME_MAX,
  tokenNameClash,
  tokenUsageCounts,
  tokenVarName,
  type DescribedTokenUsage,
  type TokenUsageOwner,
} from './tokens';
export {
  componentNamedLike,
  findInstances,
  resolveInstance,
  type ResolvedInstance,
} from './components';
export {
  planDetachInstance,
  planExtractComponent,
  planRenameVariant,
  type DetachInstanceOptions,
  type ExtractComponentOptions,
  type VariantRename,
} from './plans';
export {
  bindRefOf,
  SAMPLE_MAX_JSON_LENGTH,
  SAMPLE_MAX_KEY_LENGTH,
  SAMPLE_MAX_KEYS,
  SAMPLE_MAX_ROWS,
  SAMPLE_MAX_STRING_LENGTH,
  sampleProblem,
  type SampleProblem,
} from './samples';
export {
  isValidEventName,
  isValidHandlerName,
  isValidPropName,
  parseDocument,
  validateDocument,
  type ParseResult,
  type ValidationCode,
  type ValidationIssue,
} from './validate';
