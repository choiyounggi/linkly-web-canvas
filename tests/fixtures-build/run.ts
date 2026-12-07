// `pnpm verify:fixtures [-- name ...]`: for each fixture document, writes the
// generated project to fixtures/out/<name>/, installs it, type-checks and
// builds it, then compares each page as the canvas runtime draws it with the
// same page in the built app (vite preview), pixel by pixel. One line per
// fixture × page × breakpoint, a summary line, exit 1 when anything failed.
import { spawn, type ChildProcess } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { loadMessageSchema, message } from '../../packages/canvas-runtime/src/protocol';
import type { CanvasDocument } from '../../packages/ir/src/index';
import { loadFixture, pagesOf, writeFixtureProject, type PageInfo } from './generate';
import {
  BREAKPOINT_WIDTHS,
  breakpointsOf,
  compareImages,
  diffPasses,
  FIXTURES,
  formatLine,
  formatPercent,
  formatSummary,
  MAX_DIFF_RATIO,
  screenshotName,
  selectFixtures,
  SizeMismatchError,
  tail,
  type BreakpointName,
  type Image,
  type StepResult,
} from './lib';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const HARNESS_FILE = fileURLToPath(new URL('./harness.html', import.meta.url));

/** The canvas runtime's dev server for this check (the e2e suites use 5174). */
const RUNTIME_PORT = 5274;
const RUNTIME_URL = `http://localhost:${RUNTIME_PORT}/`;
/** Fixture i's built app is previewed on PREVIEW_BASE_PORT + i. */
const PREVIEW_BASE_PORT = 4400;
/**
 * Serves harness.html, the editor's stand-in; the runtime's frame-ancestors
 * (LINKLY_EDITOR_ORIGIN) names this origin. A real loopback server: Chromium's
 * local network access check blocks a public origin (a page.route one
 * included) from framing the runtime on localhost.
 */
const HARNESS_PORT = 4499;
const HARNESS_ORIGIN = `http://localhost:${HARNESS_PORT}`;
/** The editor's smallest frame height (apps/editor CanvasArea CANVAS_MIN_HEIGHT). */
const CANVAS_MIN_HEIGHT = 600;
const STEP_TIMEOUT_MS = 300_000;
const SERVER_START_TIMEOUT_MS = 60_000;
const FAILED_OUTPUT_LINES = 40;

// Playwright is a dev dependency of the e2e suites, not of the root: load the
// editor's copy. Its types do not resolve from here (TypeScript follows the
// pnpm symlink, where `playwright/test` is not found), so the few calls this
// file makes are typed below.
interface Screenshot {
  animations: 'disabled';
  fullPage?: boolean;
}
interface Frame {
  evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
}
interface Page extends Frame {
  goto(url: string, options?: { waitUntil: 'load' | 'networkidle' }): Promise<unknown>;
  on(event: 'pageerror', listener: (error: Error) => void): void;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  locator(selector: string): { screenshot(options: Screenshot): Promise<Buffer> };
  screenshot(options: Screenshot): Promise<Buffer>;
}
interface BrowserContext {
  newPage(): Promise<Page>;
  close(): Promise<void>;
}
interface Browser {
  newContext(options: { viewport: { width: number; height: number } }): Promise<BrowserContext>;
  close(): Promise<void>;
}
const requireFromEditor = createRequire(`${REPO}apps/editor/package.json`);
const { chromium } = requireFromEditor('@playwright/test') as {
  chromium: { launch(): Promise<Browser> };
};

/** The browser page's globals the evaluate callbacks use (this file has no DOM lib). */
type HarnessWindow = {
  loadCanvas(
    url: string,
    nonce: string,
    width: number,
    min: number,
    load: unknown,
  ): Promise<number>;
};
type PageDocument = { document: { fonts: { ready: Promise<unknown> } } };

interface StepRun {
  code: number | null;
  ms: number;
  output: string;
}

/** Runs `command args` in `cwd` to completion, stdout and stderr together. */
function runStep(command: string, args: string[], cwd: string): Promise<StepRun> {
  const start = Date.now();
  return new Promise((resolve) => {
    let output = '';
    const child = spawn(command, args, {
      cwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      output += `\n(killed after ${STEP_TIMEOUT_MS / 1000} s)\n`;
      child.kill('SIGKILL');
    }, STEP_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: null, ms: Date.now() - start, output: `${output}\n${error.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, ms: Date.now() - start, output });
    });
  });
}

interface Server {
  child: ChildProcess;
  output: () => string;
}

/** Every server this run started, so an interrupt can stop them too. */
const servers = new Set<Server>();

/**
 * Starts a long-running server in its own process group and waits until
 * `url` answers. Throws (after stopping it) when it exits or times out first.
 */
async function startServer(
  command: string,
  args: string[],
  cwd: string,
  url: string,
  env: NodeJS.ProcessEnv = {},
): Promise<Server> {
  let output = '';
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  child.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const server: Server = { child, output: () => output };
  servers.add(server);
  const deadline = Date.now() + SERVER_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) break;
    try {
      const response = await fetch(url);
      if (response.ok) return server;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  stopServer(server);
  throw new Error(`${command} ${args.join(' ')} did not answer ${url}:\n${tail(output, 20)}`);
}

/** Stops the server's whole process group (pnpm and the vite it started), nothing else. */
function stopServer(server: Server): void {
  servers.delete(server);
  const pid = server.child.pid;
  if (pid === undefined || server.child.exitCode !== null) return;
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
}

/** Serves harness.html at HARNESS_ORIGIN/harness.html (404 for anything else) until closed. */
async function startHarness(): Promise<HttpServer> {
  const html = await readFile(HARNESS_FILE, 'utf8');
  const server = createHttpServer((request, response) => {
    if (request.method === 'GET' && request.url === '/harness.html') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(HARNESS_PORT, 'localhost', () => resolve());
  });
  return server;
}

const decode = (png: Buffer): Image => {
  const { width, height, data } = PNG.sync.read(png);
  return { width, height, data };
};

const encode = (image: Image): Buffer =>
  PNG.sync.write(Object.assign(new PNG({ width: image.width, height: image.height }), image));

/** The `load` message the editor's bridge sends, built and checked with the protocol module. */
function loadMessage(doc: CanvasDocument, rootId: string) {
  return loadMessageSchema.parse(message({ type: 'load', doc, rootId, docVersion: 0, loadId: 1 }));
}

/** Screenshot of the page as the canvas runtime draws it, and the frame height used. */
async function captureCanvas(
  browser: Browser,
  doc: CanvasDocument,
  page: PageInfo,
  width: number,
): Promise<{ png: Buffer; height: number }> {
  const context = await browser.newContext({ viewport: { width, height: CANVAS_MIN_HEIGHT } });
  try {
    const tab: Page = await context.newPage();
    await tab.goto(`${HARNESS_ORIGIN}/harness.html`);
    const load = loadMessage(doc, page.root);
    const height = await tab.evaluate(
      ([url, nonce, w, min, msg]) =>
        (globalThis as unknown as HarnessWindow).loadCanvas(url, nonce, w, min, msg),
      [RUNTIME_URL, `fixtures-${Date.now()}`, width, CANVAS_MIN_HEIGHT, load] as const,
    );
    await tab.setViewportSize({ width, height });
    const png = await tab.locator('#canvas').screenshot({ animations: 'disabled' });
    return { png, height };
  } finally {
    await context.close();
  }
}

/** Full-page screenshot of the built app at `route`, `width` wide and at least `height` tall. */
async function captureApp(
  browser: Browser,
  origin: string,
  route: string,
  width: number,
  height: number,
): Promise<Buffer> {
  const context = await browser.newContext({ viewport: { width, height } });
  try {
    const tab = await context.newPage();
    const errors: string[] = [];
    tab.on('pageerror', (error) => errors.push(error.message));
    await tab.goto(`${origin}${route}`, { waitUntil: 'networkidle' });
    await tab.evaluate(
      () => (globalThis as unknown as PageDocument).document.fonts.ready.then(() => undefined),
      undefined,
    );
    if (errors.length > 0) throw new Error(`the app threw: ${errors.join('; ')}`);
    return await tab.screenshot({ fullPage: true, animations: 'disabled' });
  } finally {
    await context.close();
  }
}

interface Steps {
  install: StepResult;
  tsc: StepResult;
  build: StepResult;
}

/** Install, type-check and build in `dir`; stops at the first failure (the rest are `skip`). */
async function buildProject(name: string, dir: string): Promise<Steps> {
  const steps: Steps = { install: 'skip', tsc: 'skip', build: 'skip' };
  const plan: [keyof Steps, string[]][] = [
    ['install', ['install', '--ignore-workspace', '--no-frozen-lockfile']],
    ['tsc', ['exec', 'tsc', '--noEmit']],
    ['build', ['exec', 'vite', 'build']],
  ];
  for (const [step, args] of plan) {
    const run = await runStep('pnpm', args, dir);
    steps[step] = run.code === 0 ? 'ok' : 'fail';
    console.log(
      `fixture=${name} step=${step} exit=${run.code ?? 'none'} time=${(run.ms / 1000).toFixed(1)}s`,
    );
    if (run.code !== 0) {
      console.log(`--- last ${FAILED_OUTPUT_LINES} lines of pnpm ${args.join(' ')} ---`);
      console.log(tail(run.output, FAILED_OUTPUT_LINES));
      console.log('---');
      return steps;
    }
  }
  return steps;
}

/** Compares one page at one breakpoint; saves the three images when it fails. */
async function comparePage(
  browser: Browser,
  dir: string,
  origin: string,
  doc: CanvasDocument,
  page: PageInfo,
  bp: BreakpointName,
): Promise<{ diff: string; ok: boolean; detail?: string }> {
  const width = BREAKPOINT_WIDTHS[bp];
  const canvas = await captureCanvas(browser, doc, page, width);
  const app = await captureApp(browser, origin, page.route, width, canvas.height);
  const save = async (diffImage: Image) => {
    await writeFile(`${dir}/${screenshotName(page.name, bp, 'canvas')}`, canvas.png);
    await writeFile(`${dir}/${screenshotName(page.name, bp, 'app')}`, app);
    await writeFile(`${dir}/${screenshotName(page.name, bp, 'diff')}`, encode(diffImage));
  };
  try {
    const result = compareImages(decode(canvas.png), decode(app));
    const ok = diffPasses(result.ratio);
    if (ok) return { diff: formatPercent(result.ratio), ok };
    await save(result.image);
    return {
      diff: formatPercent(result.ratio),
      ok,
      detail: `over ${formatPercent(MAX_DIFF_RATIO)}: canvas, app and diff images saved in ${dir}`,
    };
  } catch (error) {
    if (!(error instanceof SizeMismatchError)) throw error;
    await save(error.image);
    return {
      diff: formatPercent(error.ratio),
      ok: false,
      detail: `size differs: canvas ${error.a.width}x${error.a.height}, app ${error.b.width}x${error.b.height}; images saved in ${dir}`,
    };
  }
}

/** One fixture end to end; true when everything passed. */
async function verifyFixture(browser: Browser, name: string): Promise<boolean> {
  const doc = await loadFixture(REPO, name);
  const pages = pagesOf(doc);
  const dir = await writeFixtureProject(REPO, name, doc);
  const steps = await buildProject(name, dir);
  const built = steps.build === 'ok';
  const rows = pages.flatMap((page) => breakpointsOf(name).map((bp) => ({ page, bp })));
  if (rows.length === 0) {
    console.log(`fixture=${name} has no pages: nothing to compare`);
    return false;
  }
  let passed = built;
  let preview: Server | undefined;
  try {
    const port = PREVIEW_BASE_PORT + FIXTURES.indexOf(name as (typeof FIXTURES)[number]);
    const origin = `http://localhost:${port}`;
    if (built) {
      preview = await startServer(
        'pnpm',
        ['exec', 'vite', 'preview', '--port', String(port), '--strictPort'],
        dir,
        `${origin}/`,
      );
    }
    for (const { page, bp } of rows) {
      let diff = 'skip';
      let detail: string | undefined;
      if (built) {
        try {
          const result = await comparePage(browser, dir, origin, doc, page, bp);
          diff = result.diff;
          detail = result.detail;
          if (!result.ok) passed = false;
        } catch (error) {
          diff = 'error';
          detail = error instanceof Error ? error.message : String(error);
          passed = false;
        }
      }
      console.log(formatLine({ fixture: name, page: page.name, bp, ...steps, diff }));
      if (detail !== undefined) console.log(`  ${detail}`);
    }
  } finally {
    if (preview !== undefined) stopServer(preview);
  }
  return passed;
}

export async function main(args: string[]): Promise<number> {
  const started = Date.now();
  let names: string[];
  try {
    names = selectFixtures(args);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  const stopAll = () => {
    for (const server of [...servers]) stopServer(server);
  };
  process.once('SIGINT', () => {
    stopAll();
    process.exit(130);
  });
  let passed = 0;
  let failed = 0;
  let browser: Browser | undefined;
  let harness: HttpServer | undefined;
  try {
    harness = await startHarness();
    await startServer(
      'pnpm',
      [
        '--filter',
        '@linkly/canvas-runtime',
        'exec',
        'vite',
        '--port',
        String(RUNTIME_PORT),
        '--strictPort',
      ],
      REPO,
      RUNTIME_URL,
      { LINKLY_EDITOR_ORIGIN: HARNESS_ORIGIN },
    );
    browser = await chromium.launch();
    for (const name of names) {
      let ok = false;
      try {
        ok = await verifyFixture(browser, name);
      } catch (error) {
        console.log(`fixture=${name} error: ${error instanceof Error ? error.message : error}`);
      }
      if (ok) passed++;
      else failed++;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    failed = names.length - passed;
  } finally {
    await browser?.close();
    harness?.close();
    stopAll();
  }
  console.log(formatSummary(passed, failed));
  console.log(`total time ${((Date.now() - started) / 1000).toFixed(1)}s`);
  return failed === 0 ? 0 : 1;
}
