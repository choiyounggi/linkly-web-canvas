export const PACKAGE_NAME = '@linkly/codegen';

export { CODEGEN_ERROR_CODES, CodegenError, type CodegenErrorCode } from './errors';
export {
  generatePage,
  type GeneratedFile,
  type GeneratedPage,
  type GeneratePageOptions,
} from './generate';
export {
  planPageWrite,
  planProjectWrite,
  type ProjectWritePlan,
  type WriteConflict,
  type WritePlan,
} from './plan';
export { viteReactAdapter, type FrameworkAdapter, type PageEntry } from './adapter';
export { generateProject, type GeneratedProject, type GenerateProjectOptions } from './project';
export { ALLOWED_TAGS } from './tags';
