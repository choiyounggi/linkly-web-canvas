// Pure helpers of the fixture build check (run.ts): which fixtures to run,
// where their output may go, how two screenshots compare and what each log
// line says. No disk, network or browser here, so they are unit-tested.
import { isAbsolute, relative, resolve, sep } from 'node:path';
import pixelmatch from 'pixelmatch';

/** The five fixtures in fixtures/documents, in the order they run. */
export const FIXTURES = ['login', 'dashboard', 'table', 'responsive', 'states'] as const;

/** Widths of the editor's breakpoints (apps/editor/src/shell/breakpoints.ts). */
export const BREAKPOINT_WIDTHS = { desktop: 1440, tablet: 768, mobile: 375 } as const;
export type BreakpointName = keyof typeof BREAKPOINT_WIDTHS;

/** Fixtures compared at every breakpoint; the others only at desktop. */
const ALL_BREAKPOINTS: ReadonlySet<string> = new Set(['responsive']);

/** pixelmatch's per-pixel colour threshold, and the most of the image that may differ. */
export const PIXEL_THRESHOLD = 0.1;
export const MAX_DIFF_RATIO = 0.005;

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
  /** The diff image pixelmatch drew. */
  image: Image;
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
  });
  const image = { width, height, data: out };
  if (a.width !== b.width || a.height !== b.height) {
    const total = Math.max(a.width, b.width) * Math.max(a.height, b.height);
    const outside = total - width * height;
    throw new SizeMismatchError(a, b, (pixels + outside) / total, image);
  }
  return { pixels, ratio: pixels / (width * height), image };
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

/** True when the ratio is within the limit (exactly MAX_DIFF_RATIO passes). */
export const diffPasses = (ratio: number): boolean => ratio <= MAX_DIFF_RATIO;

/** A ratio as a percentage with two decimals: 0.0012 → `0.12%`. */
export const formatPercent = (ratio: number): string => `${(ratio * 100).toFixed(2)}%`;

export type StepResult = 'ok' | 'fail' | 'skip';

export interface LineFields {
  fixture: string;
  page: string;
  bp: string;
  install: StepResult;
  tsc: StepResult;
  build: StepResult;
  /** A formatted percentage, or why there is none (`size`, `error`, `skip`). */
  diff: string;
}

/**
 * One log line: `fixture=login page=Login bp=desktop install=ok tsc=ok
 * build=ok diff=0.12%`. A value with a space is quoted so the line stays
 * `key=value` pairs.
 */
export function formatLine(fields: LineFields): string {
  const value = (text: string): string => {
    if (text === '') throw new Error('a log field may not be empty');
    return /\s|"/.test(text) ? JSON.stringify(text) : text;
  };
  return (['fixture', 'page', 'bp', 'install', 'tsc', 'build', 'diff'] as const)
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
