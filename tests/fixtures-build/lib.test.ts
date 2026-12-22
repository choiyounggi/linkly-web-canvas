// The pure helpers of pnpm verify:fixtures. The pipeline itself (install,
// build, browser) needs the network and runs only through that script.
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  breakpointsOf,
  COMPARE_SKIPPED,
  compareImages,
  compareSkippedLine,
  comparesCanvas,
  diffPasses,
  fixturePassed,
  isBlank,
  MAX_TILE_RATIO,
  maxTileRatio,
  mayContinue,
  stepFields,
  summarize,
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
  it('runs all ten with no names, and only the named ones otherwise', () => {
    expect(selectFixtures([])).toEqual([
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
    ]);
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
    expect(diffPasses(exact, 0)).toBe(true);
    expect(diffPasses(compareImages(a, withBlackPixels(a, 2)).ratio, 0)).toBe(false);
    expect(formatPercent(exact)).toBe('0.50%');
  });

  it('passes 0 pixels of difference and shows it as 0.00%', () => {
    expect(diffPasses(0, 0)).toBe(true);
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
        maxTile: '1.20%',
      }),
    ).toBe(
      'fixture=login page=Login bp=desktop install=ok tsc=ok build=ok diff=0.12% maxTile=1.20%',
    );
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
      maxTile: 'skip',
    } as const;
    expect(formatLine(fields)).toBe(
      'fixture=table page="User List" bp=desktop install=ok tsc=fail build=skip diff=skip maxTile=skip',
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

describe('stepFields, mayContinue, fixturePassed (step exit codes → log fields → verdict)', () => {
  it('marks steps that exit 0 ok and a fixture with every step ok and every page ok passed', () => {
    const steps = stepFields([0, 0, 0]);
    expect(steps).toEqual({ install: 'ok', tsc: 'ok', build: 'ok' });
    expect(mayContinue([0, 0])).toBe(true);
    expect(fixturePassed(steps, [{ ok: true }, { ok: true }])).toBe(true);
  });

  it('marks a step that exits non-zero fail, skips the rest and fails the fixture', () => {
    const steps = stepFields([0, 2]);
    expect(steps).toEqual({ install: 'ok', tsc: 'fail', build: 'skip' });
    expect(mayContinue([0, 2])).toBe(false);
    expect(fixturePassed(steps, [{ ok: true }])).toBe(false);
    // A step killed by a signal or that could not spawn has no exit code: also a failure.
    expect(stepFields([null])).toEqual({ install: 'fail', tsc: 'skip', build: 'skip' });
    // A run that kept going after a failure is a bug in the caller.
    expect(() => stepFields([1, 0])).toThrow(/ran after install failed/);
    expect(() => stepFields([0, 0, 0, 0])).toThrow(/4 exit codes for 3 steps/);
  });

  it('skips every step with no exit codes, and fails a fixture with no pages or one failed page', () => {
    expect(stepFields([])).toEqual({ install: 'skip', tsc: 'skip', build: 'skip' });
    expect(mayContinue([])).toBe(true);
    const ok = stepFields([0, 0, 0]);
    expect(fixturePassed(ok, [])).toBe(false);
    expect(fixturePassed(ok, [{ ok: true }, { ok: false }])).toBe(false);
    expect(fixturePassed(stepFields([]), [{ ok: true }])).toBe(false);
  });
});

describe('COMPARE_SKIPPED (fixtures built but not compared with the canvas)', () => {
  it('skips the compare for mixed, vendor and shadcn only, with the reason in its line', () => {
    const skipped = ['mixed', 'vendor', 'shadcn'];
    expect(Object.keys(COMPARE_SKIPPED)).toEqual(skipped);
    expect(FIXTURES.filter((name) => !comparesCanvas(name))).toEqual(skipped);
    for (const name of skipped) {
      expect(compareSkippedLine(name)).toBe(`${name}: compare skipped (packs)`);
    }
  });

  it('refuses a skip line for a fixture that is compared (error)', () => {
    expect(() => compareSkippedLine('login')).toThrow('fixture login is compared with the canvas');
  });

  it('passes a fixture not compared on its steps alone, with no pages (boundary)', () => {
    expect(fixturePassed(stepFields([0, 0, 0]), [], false)).toBe(true);
    expect(fixturePassed(stepFields([0, 0, 2]), [], false)).toBe(false);
    expect(fixturePassed(stepFields([0, 0, 0]), [], true)).toBe(false);
  });
});

describe('summarize (summary line and exit code)', () => {
  it('exits 0 only when every fixture passed', () => {
    expect(summarize([true, true, true, true, true])).toEqual({
      line: 'fixtures: 5 passed, 0 failed',
      exitCode: 0,
    });
  });

  it('exits 1 when one fixture failed', () => {
    expect(summarize([true, false])).toEqual({ line: 'fixtures: 1 passed, 1 failed', exitCode: 1 });
    expect(summarize([false])).toEqual({ line: 'fixtures: 0 passed, 1 failed', exitCode: 1 });
  });

  it('exits 1 when no fixture ran', () => {
    expect(summarize([])).toEqual({ line: 'fixtures: 0 passed, 0 failed', exitCode: 1 });
  });
});

describe('maxTileRatio (64×64 tiles)', () => {
  it('fails a large image where one 40×40 square differs, though the whole is under 0.5%', () => {
    const a = solid(1440, 900);
    const data = a.data.slice();
    for (let y = 100; y < 140; y++) {
      for (let x = 200; x < 240; x++) data.set([0, 0, 0, 255], (y * 1440 + x) * 4);
    }
    const result = compareImages(a, { ...a, data });
    expect(result.pixels).toBe(1600);
    expect(result.ratio).toBeLessThan(0.005);
    expect(result.maxTile).toBeGreaterThan(MAX_TILE_RATIO);
    expect(diffPasses(result.ratio, result.maxTile)).toBe(false);
  });

  it('gives 0 for identical images, and passes a tile at exactly 10%', () => {
    expect(compareImages(solid(130, 70), solid(130, 70)).maxTile).toBe(0);
    expect(diffPasses(0, MAX_TILE_RATIO)).toBe(true);
    expect(diffPasses(0, MAX_TILE_RATIO + 0.0001)).toBe(false);
  });

  it('counts a cut-off edge tile over its own area, and rejects a tile size that is not positive', () => {
    // 65 px wide: the second column of tiles is 1 px wide and 10 px tall.
    const a = solid(65, 10);
    const data = a.data.slice();
    for (let y = 0; y < 10; y++) data.set([0, 0, 0, 255], (y * 65 + 64) * 4);
    expect(compareImages(a, { ...a, data }).maxTile).toBe(1);
    expect(() => maxTileRatio(a, 0)).toThrow(/not a positive integer/);
  });
});

describe('isBlank', () => {
  it('is false for an image with two colours', () => {
    expect(isBlank(withBlackPixels(solid(3, 3), 1))).toBe(false);
  });

  it('is true for one colour, and for a 1-pixel image', () => {
    expect(isBlank(solid(10, 10))).toBe(true);
    expect(isBlank(solid(1, 1))).toBe(true);
  });

  it('tells alpha apart: transparent and opaque white are two colours', () => {
    const image = solid(2, 1);
    const data = image.data.slice();
    data[7] = 0;
    expect(isBlank({ ...image, data })).toBe(false);
  });
});
