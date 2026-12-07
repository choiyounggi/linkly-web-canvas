// The pure helpers of pnpm verify:fixtures. The pipeline itself (install,
// build, browser) needs the network and runs only through that script.
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  breakpointsOf,
  compareImages,
  diffPasses,
  fileInside,
  FIXTURES,
  formatLine,
  formatPercent,
  formatSummary,
  MAX_DIFF_RATIO,
  outputDir,
  screenshotName,
  selectFixtures,
  SizeMismatchError,
  tail,
  type Image,
} from './lib';

const REPO = resolve('/repo');

/** A `width` × `height` image of one opaque colour. */
function solid(width: number, height: number, rgb: [number, number, number] = [255, 255, 255]) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([...rgb, 255], i);
  return { width, height, data } satisfies Image;
}

/** `image` with its first `count` pixels painted black. */
function withBlackPixels(image: Image, count: number): Image {
  const data = image.data.slice();
  for (let i = 0; i < count; i++) data.set([0, 0, 0, 255], i * 4);
  return { ...image, data };
}

describe('selectFixtures', () => {
  it('runs all five with no names, and only the named ones otherwise', () => {
    expect(selectFixtures([])).toEqual(['login', 'dashboard', 'table', 'responsive', 'states']);
    expect(selectFixtures(['--', 'login'])).toEqual(['login']);
    expect(selectFixtures(['table', 'login', 'table'])).toEqual(['table', 'login']);
  });

  it('rejects a name that is not a fixture instead of running nothing', () => {
    expect(() => selectFixtures(['logn'])).toThrow(/unknown fixture logn/);
  });

  it('treats a lone -- as no names', () => {
    expect(selectFixtures(['--'])).toEqual([...FIXTURES]);
  });
});

describe('outputDir and fileInside', () => {
  it('gives <repo>/fixtures/out/<name> and paths inside it', () => {
    const dir = outputDir(REPO, 'login');
    expect(dir).toBe(resolve(REPO, 'fixtures/out/login'));
    expect(fileInside(dir, 'src/pages/Login/Login.tsx')).toBe(
      resolve(dir, 'src/pages/Login/Login.tsx'),
    );
  });

  it('refuses names and file paths that would leave fixtures/out', () => {
    expect(() => outputDir(REPO, '..')).toThrow(/not a plain lowercase folder name/);
    expect(() => outputDir(REPO, '../src')).toThrow(/not a plain lowercase folder name/);
    expect(() => outputDir(REPO, 'a/b')).toThrow(/not a plain lowercase folder name/);
    expect(() => outputDir(REPO, '/etc')).toThrow(/not a plain lowercase folder name/);
    const dir = outputDir(REPO, 'login');
    expect(() => fileInside(dir, '../dashboard/index.html')).toThrow(/outside/);
    expect(() => fileInside(dir, '/etc/passwd')).toThrow(/outside/);
  });

  it('refuses an empty name and an empty file path (the folder itself)', () => {
    expect(() => outputDir(REPO, '')).toThrow(/not a plain lowercase folder name/);
    expect(() => fileInside(outputDir(REPO, 'login'), '')).toThrow(/outside/);
    expect(() => fileInside(outputDir(REPO, 'login'), '.')).toThrow(/outside/);
  });
});

describe('compareImages', () => {
  it('counts the pixels that differ over all pixels', () => {
    const a = solid(10, 10);
    const result = compareImages(a, withBlackPixels(a, 3));
    expect(result.pixels).toBe(3);
    expect(result.ratio).toBeCloseTo(0.03);
    expect(result.image).toMatchObject({ width: 10, height: 10 });
  });

  it('gives 0 for identical images, and pixels under the threshold do not count', () => {
    expect(compareImages(solid(4, 3), solid(4, 3))).toMatchObject({ pixels: 0, ratio: 0 });
    // A one-step colour change is far below threshold 0.1.
    expect(compareImages(solid(4, 3), solid(4, 3, [254, 255, 255])).pixels).toBe(0);
  });

  it('throws a SizeMismatchError with both sizes and a ratio counting the non-overlap', () => {
    const error = (() => {
      try {
        compareImages(solid(10, 10), solid(10, 12));
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(SizeMismatchError);
    const mismatch = error as SizeMismatchError;
    expect(mismatch.a).toMatchObject({ width: 10, height: 10 });
    expect(mismatch.b).toMatchObject({ width: 10, height: 12 });
    // 20 of the 120 bounding-box pixels lie outside the overlap; the overlap is identical.
    expect(mismatch.ratio).toBeCloseTo(20 / 120);
    expect(mismatch.message).toContain('10x10 vs 10x12');
  });

  it('throws for an empty image and for data of the wrong length', () => {
    expect(() => compareImages(solid(0, 0), solid(0, 0))).toThrow(/empty/);
    const short = { width: 2, height: 2, data: new Uint8Array(12) };
    expect(() => compareImages(short, solid(2, 2))).toThrow(/12 bytes, expected 16/);
  });
});

describe('diffPasses and formatPercent', () => {
  it('passes exactly 0.5% and fails anything above it', () => {
    // 1 different pixel in 200 is exactly 0.5%.
    const a = solid(20, 10);
    const exact = compareImages(a, withBlackPixels(a, 1)).ratio;
    expect(exact).toBe(MAX_DIFF_RATIO);
    expect(diffPasses(exact)).toBe(true);
    expect(diffPasses(compareImages(a, withBlackPixels(a, 2)).ratio)).toBe(false);
    expect(formatPercent(exact)).toBe('0.50%');
  });

  it('passes 0 pixels of difference and shows it as 0.00%', () => {
    expect(diffPasses(0)).toBe(true);
    expect(formatPercent(0)).toBe('0.00%');
    expect(formatPercent(0.0012)).toBe('0.12%');
  });
});

describe('formatLine, formatSummary, tail, screenshotName', () => {
  it('writes one key=value line per fixture, page and breakpoint', () => {
    expect(
      formatLine({
        fixture: 'login',
        page: 'Login',
        bp: 'desktop',
        install: 'ok',
        tsc: 'ok',
        build: 'ok',
        diff: '0.12%',
      }),
    ).toBe('fixture=login page=Login bp=desktop install=ok tsc=ok build=ok diff=0.12%');
    expect(formatSummary(5, 0)).toBe('fixtures: 5 passed, 0 failed');
  });

  it('quotes a page name with a space and refuses an empty field', () => {
    const fields = {
      fixture: 'table',
      page: 'User List',
      bp: 'desktop',
      install: 'ok',
      tsc: 'fail',
      build: 'skip',
      diff: 'skip',
    } as const;
    expect(formatLine(fields)).toBe(
      'fixture=table page="User List" bp=desktop install=ok tsc=fail build=skip diff=skip',
    );
    expect(() => formatLine({ ...fields, page: '' })).toThrow(/may not be empty/);
  });

  it('keeps the last lines of output, and all of it when shorter', () => {
    expect(tail('a\nb\nc\nd\n', 2)).toBe('c\nd');
    expect(tail('only\n', 40)).toBe('only');
    expect(tail('', 40)).toBe('');
  });

  it('names screenshots by page, breakpoint and kind with safe characters', () => {
    expect(screenshotName('User List', 'mobile', 'diff')).toBe('User_List-mobile-diff.png');
    expect(screenshotName('../x', 'desktop', 'app')).toBe('.._x-desktop-app.png');
  });

  it('compares responsive at three breakpoints and the rest at desktop only', () => {
    expect(breakpointsOf('responsive')).toEqual(['desktop', 'tablet', 'mobile']);
    expect(breakpointsOf('login')).toEqual(['desktop']);
  });
});
