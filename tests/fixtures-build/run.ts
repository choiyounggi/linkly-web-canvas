// `pnpm verify:fixtures [-- name ...]`: for each fixture document, writes the
// generated project to fixtures/out/<name>/, installs it, type-checks and
// builds it, then compares each page as the canvas runtime draws it with the
// same page in the built app (vite preview), pixel by pixel. One line per
// fixture × page × breakpoint, a summary line, exit 1 when anything failed.
// A fixture in COMPARE_SKIPPED is only built, and prints why it is not compared.
import { spawn, type ChildProcess } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadMessageSchema, message } from '../../packages/canvas-runtime/src/protocol';
import type { CanvasDocument } from '../../packages/ir/src/index';
import { comparePage, type Captures, type PageResult } from './compare';
import { loadFixture, pagesOf, writeFixtureProject, type PageInfo } from './generate';
import {
  BREAKPOINT_WIDTHS,
  breakpointsOf,
  compareSkippedLine,
  comparesCanvas,
  FIXTURES,
  fixturePassed,
  formatLine,
  mayContinue,
  screenshotName,
  selectFixtures,
  stepFields,
  STEPS,
  summarize,
  tail,
  type BreakpointName,
  type StepName,
  type Steps,
} from './lib';
import { ensurePortFree } from './ports';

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
/** How long a server must stay up after it first answers (a --strictPort clash exits at once). */
const SERVER_ALIVE_CHECK_MS = 300;
const APP_RENDER_TIMEOUT_MS = 10_000;
const FAILED_OUTPUT_LINES = 40;

const STEP_ARGS: Record<StepName, string[]> = {
  install: ['install', '--ignore-workspace', '--no-frozen-lockfile'],
  tsc: ['exec', 'tsc', '--noEmit'],
  build: ['exec', 'vite', 'build'],
};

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
  url(): string;
}
interface Page extends Frame {
  goto(url: string, options?: { waitUntil: 'load' | 'networkidle' }): Promise<unknown>;
  on(event: 'pageerror', listener: (error: Error) => void): void;
  frames(): Frame[];
  waitForFunction<A>(
    fn: (arg: A) => boolean,
    arg: A,
    options: { timeout: number },
  ): Promise<unknown>;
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

// The browser globals the evaluate callbacks use (this file has no DOM lib).
type HarnessWindow = {
  loadCanvas(
    url: string,
    nonce: string,
    width: number,
    min: number,
    load: unknown,
  ): Promise<number>;
  settleCanvas(): Promise<number>;
};
type AssetImage = {
  complete: boolean;
  addEventListener(type: 'load' | 'error', listener: () => void, options: { once: true }): void;
  decode(): Promise<void>;
};
type BrowserDocument = {
  document: {
    fonts: { ready: Promise<unknown> };
    images: ArrayLike<AssetImage>;
    getElementById(id: string): { childElementCount: number } | null;
  };
};

/** In the page: resolves once its fonts are ready and every <img> has loaded (or failed) and decoded. */
const waitForAssets = async (): Promise<void> => {
  const { document } = globalThis as unknown as BrowserDocument;
  await document.fonts.ready;
  await Promise.all(
    Array.from(document.images, async (image) => {
      if (!image.complete) {
        await new Promise<void>((resolve) => {
          image.addEventListener('load', () => resolve(), { once: true });
          image.addEventListener('error', () => resolve(), { once: true });
        });
      }
      // A broken image cannot decode; it is drawn broken on both sides.
      await image.decode().catch(() => undefined);
    }),
  );
};

/** Ends a process group (the child and everything it started); a gone group is fine. */
function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    // Already gone.
  }
}

interface StepRun {
  code: number | null;
  ms: number;
  output: string;
}

/**
 * Runs `command args` in `cwd` to completion, stdout and stderr together, in
 * its own process group: a timeout kills the group, so nothing pnpm started
 * stays behind.
 */
function runStep(command: string, args: string[], cwd: string): Promise<StepRun> {
  const start = Date.now();
  return new Promise((resolve) => {
    let output = '';
    const child = spawn(command, args, {
      cwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const timer = setTimeout(() => {
      output += `\n(killed after ${STEP_TIMEOUT_MS / 1000} s)\n`;
      killGroup(child, 'SIGKILL');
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

const alive = (child: ChildProcess): boolean =>
  child.exitCode === null && child.signalCode === null;

/**
 * Starts a long-running server in its own process group and waits until
 * `url` answers. Throws when `port` is taken before it starts (an old server
 * there would answer for it), and (after stopping it) when it exits, times
 * out, or dies right after answering.
 */
async function startServer(
  purpose: string,
  port: number,
  command: string,
  args: string[],
  cwd: string,
  url: string,
  env: NodeJS.ProcessEnv = {},
): Promise<Server> {
  await ensurePortFree(port, purpose);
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
  while (Date.now() < deadline && alive(child)) {
    let answered = false;
    try {
      answered = (await fetch(url)).ok;
    } catch {
      // Not listening yet.
    }
    if (answered) {
      await new Promise((resolve) => setTimeout(resolve, SERVER_ALIVE_CHECK_MS));
      if (alive(child)) return server;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  stopServer(server);
  throw new Error(
    `${purpose}: ${command} ${args.join(' ')} did not stay up answering ${url}:\n${tail(output, 20)}`,
  );
}

/** Stops the server's whole process group (pnpm and the vite it started), nothing else. */
function stopServer(server: Server): void {
  servers.delete(server);
  killGroup(server.child, 'SIGTERM');
}

/** Serves harness.html at HARNESS_ORIGIN/harness.html (404 for anything else) until closed. */
async function startHarness(): Promise<HttpServer> {
  await ensurePortFree(HARNESS_PORT, 'canvas harness');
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

/** The `load` message the editor's bridge sends, built and checked with the protocol module. */
function loadMessage(doc: CanvasDocument, rootId: string) {
  return loadMessageSchema.parse(message({ type: 'load', doc, rootId, docVersion: 0, loadId: 1 }));
}

/**
 * The page as the canvas runtime draws it: loaded through the harness, then,
 * once the runtime frame's fonts and images are in, settled again (they may
 * change its height) before the screenshot.
 */
async function captureCanvas(
  browser: Browser,
  doc: CanvasDocument,
  page: PageInfo,
  width: number,
): Promise<{ png: Buffer; height: number }> {
  const context = await browser.newContext({ viewport: { width, height: CANVAS_MIN_HEIGHT } });
  try {
    const tab = await context.newPage();
    await tab.goto(`${HARNESS_ORIGIN}/harness.html`);
    const load = loadMessage(doc, page.root);
    await tab.evaluate(
      ([url, nonce, w, min, msg]) =>
        (globalThis as unknown as HarnessWindow).loadCanvas(url, nonce, w, min, msg),
      [RUNTIME_URL, `fixtures-${Date.now()}`, width, CANVAS_MIN_HEIGHT, load] as const,
    );
    const frame = tab.frames().find((f) => f.url().startsWith(RUNTIME_URL));
    if (frame === undefined) throw new Error('the harness has no canvas runtime frame');
    await frame.evaluate(waitForAssets, undefined);
    const height = await tab.evaluate(
      () => (globalThis as unknown as HarnessWindow).settleCanvas(),
      undefined,
    );
    await tab.setViewportSize({ width, height });
    const png = await tab.locator('#canvas').screenshot({ animations: 'disabled' });
    return { png, height };
  } finally {
    await context.close();
  }
}

/**
 * Full-page screenshot of the built app at `url`, `width` wide and at least
 * `height` tall, once React has put something in #root and the page's fonts
 * and images are in.
 */
async function captureApp(
  browser: Browser,
  url: string,
  width: number,
  height: number,
): Promise<Buffer> {
  const context = await browser.newContext({ viewport: { width, height } });
  try {
    const tab = await context.newPage();
    const errors: string[] = [];
    tab.on('pageerror', (error) => errors.push(error.message));
    await tab.goto(url, { waitUntil: 'networkidle' });
    await tab.waitForFunction(
      () =>
        ((globalThis as unknown as BrowserDocument).document.getElementById('root')
          ?.childElementCount ?? 0) > 0,
      undefined,
      { timeout: APP_RENDER_TIMEOUT_MS },
    );
    await tab.evaluate(waitForAssets, undefined);
    if (errors.length > 0) throw new Error(`the app threw: ${errors.join('; ')}`);
    return await tab.screenshot({ fullPage: true, animations: 'disabled' });
  } finally {
    await context.close();
  }
}

/** Install, type-check and build in `dir`; stops at the first step that does not exit 0. */
async function buildProject(name: string, dir: string): Promise<Steps> {
  const codes: (number | null)[] = [];
  for (const step of STEPS) {
    if (!mayContinue(codes)) break;
    const args = STEP_ARGS[step];
    const run = await runStep('pnpm', args, dir);
    codes.push(run.code);
    console.log(
      `fixture=${name} step=${step} exit=${run.code ?? 'none'} time=${(run.ms / 1000).toFixed(1)}s`,
    );
    if (run.code !== 0) {
      console.log(`--- last ${FAILED_OUTPUT_LINES} lines of pnpm ${args.join(' ')} ---`);
      console.log(tail(run.output, FAILED_OUTPUT_LINES));
      console.log('---');
    }
  }
  return stepFields(codes);
}

/** Saves a failed page's images next to its project. */
async function saveImages(
  dir: string,
  page: PageInfo,
  bp: BreakpointName,
  images: NonNullable<PageResult['images']>,
): Promise<void> {
  await writeFile(`${dir}/${screenshotName(page.name, bp, 'canvas')}`, images.canvas);
  await writeFile(`${dir}/${screenshotName(page.name, bp, 'app')}`, images.app);
  if (images.diff !== undefined) {
    await writeFile(`${dir}/${screenshotName(page.name, bp, 'diff')}`, images.diff);
  }
}

/** One fixture end to end; true when everything passed. */
async function verifyFixture(browser: Browser, name: string): Promise<boolean> {
  const doc = await loadFixture(REPO, name);
  const pages = pagesOf(doc);
  const dir = await writeFixtureProject(REPO, name, doc);
  const steps = await buildProject(name, dir);
  if (!comparesCanvas(name)) {
    console.log(compareSkippedLine(name));
    return fixturePassed(steps, [], false);
  }
  const built = steps.build === 'ok';
  const rows = pages.flatMap((page) => breakpointsOf(name).map((bp) => ({ page, bp })));
  if (rows.length === 0) console.log(`fixture=${name} has no pages: nothing to compare`);
  const results: { ok: boolean }[] = [];
  let preview: Server | undefined;
  try {
    const port = PREVIEW_BASE_PORT + FIXTURES.indexOf(name as (typeof FIXTURES)[number]);
    const origin = `http://localhost:${port}`;
    if (built) {
      preview = await startServer(
        `preview of ${name}`,
        port,
        'pnpm',
        ['exec', 'vite', 'preview', '--port', String(port), '--strictPort'],
        dir,
        `${origin}/`,
      );
    }
    for (const { page, bp } of rows) {
      let result: PageResult = { ok: false, diff: 'skip', maxTile: 'skip' };
      if (built) {
        const captures: Captures = {
          canvas: (width) => captureCanvas(browser, doc, page, width),
          app: (url, width, height) => captureApp(browser, url, width, height),
        };
        try {
          result = await comparePage(captures, {
            origin,
            route: page.route,
            width: BREAKPOINT_WIDTHS[bp],
          });
          if (result.images !== undefined) await saveImages(dir, page, bp, result.images);
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          result = { ok: false, diff: 'error', maxTile: 'error', detail };
        }
      }
      results.push(result);
      const { diff, maxTile } = result;
      console.log(formatLine({ fixture: name, page: page.name, bp, ...steps, diff, maxTile }));
      if (result.detail !== undefined) {
        const saved = result.images === undefined ? '' : `; images saved in ${dir}`;
        console.log(`  ${result.detail}${saved}`);
      }
    }
  } finally {
    if (preview !== undefined) stopServer(preview);
  }
  return fixturePassed(steps, results);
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
  // Ctrl-C and a CI cancel (SIGTERM) stop every server this run started.
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const) {
    process.once(signal, () => {
      stopAll();
      process.exit(code);
    });
  }
  const results: boolean[] = [];
  let browser: Browser | undefined;
  let harness: HttpServer | undefined;
  try {
    harness = await startHarness();
    await startServer(
      'canvas runtime',
      RUNTIME_PORT,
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
      results.push(ok);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    // Fixtures that never ran count as failed.
    while (results.length < names.length) results.push(false);
  } finally {
    await browser?.close();
    harness?.close();
    stopAll();
  }
  const summary = summarize(results);
  console.log(summary.line);
  console.log(`total time ${((Date.now() - started) / 1000).toFixed(1)}s`);
  return summary.exitCode;
}
