export const PACKAGE_NAME = '@linkly/codegen';

export { CODEGEN_ERROR_CODES, CodegenError, type CodegenErrorCode } from './errors';
export {
  generatePage,
  type GeneratedFile,
  type GeneratedPage,
  type GeneratePageOptions,
} from './generate';
export { planPageWrite, type WriteConflict, type WritePlan } from './plan';
export { ALLOWED_TAGS } from './tags';
