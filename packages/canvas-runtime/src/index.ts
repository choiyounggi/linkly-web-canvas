export const PACKAGE_NAME = '@linkly/canvas-runtime';

export { startRuntime, hitTest, type Runtime, type RuntimeOptions } from './runtime';
export { createRectReporter, type RectReport, type RectReporter } from './rects';
export { buildPalette } from './palette';
export {
  createPackLoader,
  PACK_CODE_MAX_BYTES,
  PACK_CSS_MAX_BYTES,
  type LoadedPack,
  type PackLoader,
  type PackLoaderOptions,
} from './packLoader';
