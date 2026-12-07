// One page at one width: capture it on the canvas and in the built app, and
// compare the two. The captures are passed in, so the wiring (which capture
// is called with what, and that their two results are what gets compared) is
// unit-tested without a browser.
import { PNG } from 'pngjs';
import {
  compareImages,
  diffPasses,
  formatPercent,
  isBlank,
  MAX_DIFF_RATIO,
  MAX_TILE_RATIO,
  SizeMismatchError,
  type Image,
} from './lib';

export interface Captures {
  /** The page as the canvas runtime draws it `width` wide, and the frame height used. */
  canvas(width: number): Promise<{ png: Buffer; height: number }>;
  /** Full-page screenshot of the built app at `url`, `width` wide and at least `height` tall. */
  app(url: string, width: number, height: number): Promise<Buffer>;
}

export interface PageResult {
  ok: boolean;
  /** A formatted percentage, or `blank`. */
  diff: string;
  /** The largest tile's formatted percentage, or `blank`. */
  maxTile: string;
  /** Why it failed. */
  detail?: string;
  /** The images to save when it failed (diff missing for a blank image). */
  images?: { canvas: Buffer; app: Buffer; diff?: Buffer };
}

export const decodePng = (png: Buffer): Image => {
  const { width, height, data } = PNG.sync.read(png);
  return { width, height, data };
};

export const encodePng = (image: Image): Buffer =>
  PNG.sync.write(Object.assign(new PNG({ width: image.width, height: image.height }), image));

/**
 * Captures the canvas once at `width`, then the app once at `origin + route`
 * at that width and the canvas's height, and compares the two images.
 * Fails when either is blank, their sizes differ, the whole image differs by
 * more than MAX_DIFF_RATIO or any tile by more than MAX_TILE_RATIO.
 */
export async function comparePage(
  captures: Captures,
  { origin, route, width }: { origin: string; route: string; width: number },
): Promise<PageResult> {
  const canvas = await captures.canvas(width);
  const app = await captures.app(`${origin}${route}`, width, canvas.height);
  const canvasImage = decodePng(canvas.png);
  const appImage = decodePng(app);
  const blank = [isBlank(canvasImage) && 'blank canvas', isBlank(appImage) && 'blank app'].filter(
    (text): text is string => typeof text === 'string',
  );
  if (blank.length > 0) {
    return {
      ok: false,
      diff: 'blank',
      maxTile: 'blank',
      detail: blank.join(', '),
      images: { canvas: canvas.png, app },
    };
  }
  try {
    const result = compareImages(canvasImage, appImage);
    const ok = diffPasses(result.ratio, result.maxTile);
    const fields = { diff: formatPercent(result.ratio), maxTile: formatPercent(result.maxTile) };
    if (ok) return { ok, ...fields };
    return {
      ok,
      ...fields,
      detail: `over ${formatPercent(MAX_DIFF_RATIO)} overall or ${formatPercent(MAX_TILE_RATIO)} in a tile`,
      images: { canvas: canvas.png, app, diff: encodePng(result.image) },
    };
  } catch (error) {
    if (!(error instanceof SizeMismatchError)) throw error;
    return {
      ok: false,
      diff: formatPercent(error.ratio),
      maxTile: 'size',
      detail: `size differs: canvas ${error.a.width}x${error.a.height}, app ${error.b.width}x${error.b.height}`,
      images: { canvas: canvas.png, app, diff: encodePng(error.image) },
    };
  }
}
