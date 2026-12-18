import type { NodeId } from '@linkly/ir';

export const CODEGEN_ERROR_CODES = [
  'PAGE_NOT_FOUND',
  'COMPONENT_NOT_FOUND',
  'COMPONENT_CYCLE',
  'INVALID_BINDING',
  'BIND_TYPE_CONFLICT',
  'INVALID_EVENT_SIGNATURE',
  'HANDLER_SIGNATURE_CONFLICT',
  'INVALID_PAGE_NAME',
  'STYLE_ERROR',
  'PAGE_NAME_COLLISION',
  'INVALID_ROUTE',
  'DUPLICATE_ROUTE',
  'PACK_SOURCE_MISSING',
  'PACK_SOURCE_CONFLICT',
  'DEPENDENCY_CONFLICT',
  'INVALID_PROVIDER_PROPS',
  'COMPONENT_NAME_COLLISION',
  'UNSUPPORTED_IN_COMPONENT',
  'INVALID_SAMPLE',
  'INVALID_THEME_TOKEN',
  'PACK_NOT_PINNED',
] as const;

export type CodegenErrorCode = (typeof CODEGEN_ERROR_CODES)[number];

/** Thrown when a page or project cannot be turned into code. `nodeId` names the node at fault, when there is one. */
export class CodegenError extends Error {
  readonly code: CodegenErrorCode;
  declare readonly nodeId?: NodeId;

  constructor(code: CodegenErrorCode, message: string, nodeId?: NodeId, cause?: unknown) {
    super(`${code}: ${message}`, cause === undefined ? undefined : { cause });
    this.name = 'CodegenError';
    this.code = code;
    if (nodeId !== undefined) this.nodeId = nodeId;
  }
}
