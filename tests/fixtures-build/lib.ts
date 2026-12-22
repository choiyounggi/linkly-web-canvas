// Pure helpers of the fixture build check (run.ts): which fixtures to run,
// where their output may go, how two screenshots compare and what each log
// line says. No disk, network or browser here, so they are unit-tested.
import { isAbsolute, relative, resolve, sep } from 'node:path';
import pixelmatch from 'pixelmatch';

/** The nine fixtures in fixtures/documents, in the order they run. */
export const FIXTURES = [
  'login',
  'dashboard',
  'table',
  'responsive',
  'states',
  'components',
  'variants',
  'mixed',
  'vendor',
  'shadcn',
] as const;

/**
 * Fixtures that are generated, installed, type-checked and built but not
 * compared with the canvas, each with the reason: the harness's canvas
 * runtime draws ui-kit only, not packs loaded at run time.
 */
export const COMPARE_SKIPPED: Readonly<Record<string, string>> = {
  mixed: 'packs',
  vendor: 'packs',
  shadcn: 'packs',
};

/** Whether fixture `name` is compared with the canvas (see COMPARE_SKIPPED). */
export const comparesCanvas = (name: string): boolean => !Object.hasOwn(COMPARE_SKIPPED, name);

/** The line a fixture not compared with the canvas prints: `mixed: compare skipped (packs)`. */
export const compareSkippedLine = (name: string): string => {
  if (comparesCanvas(name)) throw new Error(`fixture ${name} is compared with the canvas`);
  return `${name}: compare skipped (${COMPARE_SKIPPED[name] as string})`;
};

/** Widths of the editor's breakpoints (apps/editor/src/shell/breakpoints.ts). */
export const BREAKPOINT_WIDTHS = { desktop: 1440, tablet: 768, mobile: 375 } as const;
export type BreakpointName = keyof typeof BREAKPOINT_WIDTHS;

/** Fixtures compared at every breakpoint; the others only at desktop. */
const ALL_BREAKPOINTS: ReadonlySet<string> = new Set(['responsive']);

/** pixelmatch's per-pixel colour threshold, and the most of the image that may differ. */
export const PIXEL_THRESHOLD = 0.1;
export const MAX_DIFF_RATIO = 0.005;
/**
 * Side of the square tiles also checked one by one, and the most of any one
 * tile that may differ: a lost button is far under 0.5% of a large page but
 * most of its tile.
 */
export const TILE_SIZE = 64;
export const MAX_TILE_RATIO = 0.1;
/** The colour pixelmatch paints a different pixel in its diff image (others are grey or yellow). */
const DIFF_COLOR: [number, number, number] = [255, 0, 0];

export const breakpointsOf = (fixture: string): BreakpointName[] =>
  ALL_BREAKPOINTS.has(fixture) ? ['desktop', 'tablet', 'mobile'] : ['desktop'];

/**
 * The fixtures `args` names (`pnpm verify:fixtures -- login`), every one when
 * it names none. A `--` pnpm passes through is skipped. Throws for a name
 * that is not a fixture, so a typo never runs nothing and passes.
 */
export function selectFixtures(args: readonly string[]): string[] {
  const names = args.filter((arg) => arg !== '--');
  if (names.length === 0) return [...FIXTURES];
  const known: ReadonlySet<string> = new Set(FIXTURES);
  const unknown = names.filter((name) => !known.has(name));
  if (unknown.length > 0) {
    throw new Error(`unknown fixture ${unknown.join(', ')}; use one of ${FIXTURES.join(', ')}`);
  }
  return [...new Set(names)];
}

/**
 * `<repo>/fixtures/out/<name>`, the only folder the run may delete and
 * rewrite for that fixture. Throws unless `name` is one plain folder name,
 * so `..`, `/`, `\` or an empty name can never point it elsewhere.
 */
export function outputDir(repo: string, name: string): string {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) {
    throw new Error(`fixture name ${JSON.stringify(name)} is not a plain lowercase folder name`);
  }
  const outRoot = resolve(repo, 'fixtures', 'out');
  const dir = resolve(outRoot, name);
  const rel = relative(outRoot, dir);
  if (rel !== name || rel.startsWith('..') || isAbsolute(rel) || rel.includes(sep)) {
    throw new Error(`${dir} is not directly inside ${outRoot}`);
  }
  return dir;
}

/** A path a project file is written to: inside `dir`, never outside it. */
export function fileInside(dir: string, path: string): string {
  const target = resolve(dir, path);
  const rel = relative(dir, target);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`generated file ${JSON.stringify(path)} would be written outside ${dir}`);
  }
  return target;
}

export interface Image {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel. */
  data: Uint8Array;
}

export interface Diff {
  /** Pixels pixelmatch counted as different. */
  pixels: number;
  /** pixels / (width × height). */
  ratio: number;
  /** The largest share of different pixels in one TILE_SIZE tile. */
  maxTile: number;
  /** The diff image pixelmatch drew. */
  image: Image;
}

/**
 * The largest share of different pixels (DIFF_COLOR) in any `tile` × `tile`
 * square of a pixelmatch diff image; a tile cut off by the right or bottom
 * edge counts over its own area.
 */
export function maxTileRatio(diff: Image, tile = TILE_SIZE): number {
  if (!Number.isInteger(tile) || tile <= 0)
    throw new Error(`tile size ${tile} is not a positive integer`);
  let max = 0;
  for (let top = 0; top < diff.height; top += tile) {
    for (let left = 0; left < diff.width; left += tile) {
      const right = Math.min(left + tile, diff.width);
      const bottom = Math.min(top + tile, diff.height);
      let count = 0;
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          const i = (y * diff.width + x) * 4;
          if (
            diff.data[i] === DIFF_COLOR[0] &&
            diff.data[i + 1] === DIFF_COLOR[1] &&
            diff.data[i + 2] === DIFF_COLOR[2]
          ) {
            count++;
          }
        }
      }
      max = Math.max(max, count / ((right - left) * (bottom - top)));
    }
  }
  return max;
}

/**
 * Whether `image` is blank: fewer than two different colours (an empty page,
 * a page that never rendered). Comparing two blank images says nothing.
 */
export function isBlank(image: Image): boolean {
  const data = image.data;
  for (let i = 4; i + 3 < data.length; i += 4) {
    if (
      data[i] !== data[0] ||
      data[i + 1] !== data[1] ||
      data[i + 2] !== data[2] ||
      data[i + 3] !== data[3]
    ) {
      return false;
    }
  }
  return true;
}

/** The top-left `width` × `height` of `image`. */
function crop(image: Image, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const start = y * image.width * 4;
    out.set(image.data.subarray(start, start + width * 4), y * width * 4);
  }
  return out;
}

function checkImage(image: Image, label: string): void {
  if (!Number.isInteger(image.width) || !Number.isInteger(image.height)) {
    throw new Error(`${label} image size ${image.width}x${image.height} is not whole pixels`);
  }
  if (image.width <= 0 || image.height <= 0) {
    throw new Error(`cannot compare an empty ${label} image (${image.width}x${image.height})`);
  }
  if (image.data.length !== image.width * image.height * 4) {
    throw new Error(
      `${label} image data has ${image.data.length} bytes, expected ${image.width * image.height * 4}`,
    );
  }
}

/**
 * How much `a` and `b` differ (pixelmatch, threshold PIXEL_THRESHOLD).
 * Throws for an empty image or data of the wrong length, and a
 * SizeMismatchError when the sizes differ: that is a failure by itself, and
 * the error carries both sizes and a ratio that counts every pixel outside
 * the overlap as different.
 */
export function compareImages(a: Image, b: Image): Diff {
  checkImage(a, 'first');
  checkImage(b, 'second');
  const width = Math.min(a.width, b.width);
  const height = Math.min(a.height, b.height);
  const out = new Uint8Array(width * height * 4);
  const pixels = pixelmatch(crop(a, width, height), crop(b, width, height), out, width, height, {
    threshold: PIXEL_THRESHOLD,
    diffColor: DIFF_COLOR,
    aaColor: [255, 255, 0],
  });
  const image = { width, height, data: out };
  if (a.width !== b.width || a.height !== b.height) {
    const total = Math.max(a.width, b.width) * Math.max(a.height, b.height);
    const outside = total - width * height;
    throw new SizeMismatchError(a, b, (pixels + outside) / total, image);
  }
  return { pixels, ratio: pixels / (width * height), maxTile: maxTileRatio(image), image };
}

export class SizeMismatchError extends Error {
  constructor(
    readonly a: Pick<Image, 'width' | 'height'>,
    readonly b: Pick<Image, 'width' | 'height'>,
    /** Different pixels in the overlap plus every pixel outside it, over the bounding box. */
    readonly ratio: number,
    /** pixelmatch's diff of the overlap. */
    readonly image: Image,
  ) {
    super(
      `image sizes differ: ${a.width}x${a.height} vs ${b.width}x${b.height} (diff ${formatPercent(ratio)} counting the non-overlap)`,
    );
    this.name = 'SizeMismatchError';
  }
}

/**
 * True when the whole image and every tile are within their limits (exactly
 * MAX_DIFF_RATIO or MAX_TILE_RATIO passes).
 */
export const diffPasses = (ratio: number, maxTile: number): boolean =>
  ratio <= MAX_DIFF_RATIO && maxTile <= MAX_TILE_RATIO;

/** A ratio as a percentage with two decimals: 0.0012 → `0.12%`. */
export const formatPercent = (ratio: number): string => `${(ratio * 100).toFixed(2)}%`;

export type StepResult = 'ok' | 'fail' | 'skip';

/** The project steps, in the order they run. */
export const STEPS = ['install', 'tsc', 'build'] as const;
export type StepName = (typeof STEPS)[number];
export type Steps = Record<StepName, StepResult>;

/**
 * The log fields of the steps from the exit codes of those that ran, in
 * STEPS order: exit 0 is `ok`, anything else (a signal or a spawn error gives
 * null) is `fail`, and every step after a failure, or that did not run, is
 * `skip`. Throws for more codes than steps or a code after a failure (the
 * caller must stop at the first failure).
 */
export function stepFields(codes: readonly (number | null)[]): Steps {
  if (codes.length > STEPS.length) {
    throw new Error(`${codes.length} exit codes for ${STEPS.length} steps`);
  }
  const failedAt = codes.findIndex((code) => code !== 0);
  if (failedAt !== -1 && failedAt < codes.length - 1) {
    throw new Error(`a step ran after ${STEPS[failedAt]} failed`);
  }
  const steps: Steps = { install: 'skip', tsc: 'skip', build: 'skip' };
  codes.forEach((code, index) => {
    steps[STEPS[index] as StepName] = code === 0 ? 'ok' : 'fail';
  });
  return steps;
}

/** True when the next step may run: every step so far exited 0. */
export const mayContinue = (codes: readonly (number | null)[]): boolean =>
  codes.every((code) => code === 0);

/**
 * Whether a fixture passed: every step `ok`, and, when it is `compared` with
 * the canvas, at least one page compared and every compared page within the
 * limits.
 */
export function fixturePassed(
  steps: Steps,
  pages: readonly { ok: boolean }[],
  compared = true,
): boolean {
  const built = STEPS.every((step) => steps[step] === 'ok');
  return compared ? built && pages.length > 0 && pages.every((p) => p.ok) : built;
}

/**
 * The summary line and the exit code of the run, from each fixture's result:
 * exit 0 only when at least one fixture ran and all passed.
 */
export function summarize(results: readonly boolean[]): { line: string; exitCode: 0 | 1 } {
  const passed = results.filter(Boolean).length;
  const failed = results.length - passed;
  return {
    line: formatSummary(passed, failed),
    exitCode: results.length > 0 && failed === 0 ? 0 : 1,
  };
}

export interface LineFields {
  fixture: string;
  page: string;
  bp: string;
  install: StepResult;
  tsc: StepResult;
  build: StepResult;
  /** A formatted percentage, or why there is none (`blank`, `error`, `skip`). */
  diff: string;
  /** The largest tile's formatted percentage, or why there is none. */
  maxTile: string;
}

/**
 * One log line: `fixture=login page=Login bp=desktop install=ok tsc=ok
 * build=ok diff=0.12% maxTile=1.20%`. A value with a space is quoted so the
 * line stays `key=value` pairs.
 */
export function formatLine(fields: LineFields): string {
  const value = (text: string): string => {
    if (text === '') throw new Error('a log field may not be empty');
    return /\s|"/.test(text) ? JSON.stringify(text) : text;
  };
  return (['fixture', 'page', 'bp', 'install', 'tsc', 'build', 'diff', 'maxTile'] as const)
    .map((key) => `${key}=${value(fields[key])}`)
    .join(' ');
}

/** The summary line: `fixtures: 5 passed, 0 failed`. */
export const formatSummary = (passed: number, failed: number): string =>
  `fixtures: ${passed} passed, ${failed} failed`;

/** The last `count` lines of `text` (trailing newlines dropped). */
export function tail(text: string, count: number): string {
  const lines = text.replace(/\n+$/, '').split('\n');
  return lines.slice(Math.max(0, lines.length - count)).join('\n');
}

/** The file name of a saved screenshot: `Login-desktop-canvas.png`. Unsafe characters become `_`. */
export const screenshotName = (page: string, bp: string, kind: 'canvas' | 'app' | 'diff'): string =>
  `${page.replace(/[^A-Za-z0-9._-]/g, '_')}-${bp}-${kind}.png`;
