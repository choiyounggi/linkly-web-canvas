import { createEmptyDocument, type CanvasDocument, type Op, type PackRef } from '@linkly/ir';
import type { ComponentPack } from '@linkly/registry';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCanvasStore, type CanvasStore } from '../canvas/canvasStore';
import { createEditorStore, type EditorStore } from '../store';
import {
  BUILDS_DISABLED_TEXT,
  POLL_INTERVAL_MS,
  REQUEST_TIMEOUT_MS,
  type PackAddFetch,
  type PackFetchResponse,
} from './buildRequests';
import {
  NOTHING_CHECKED,
  PINNED_FAILED_TEXT,
  PINNED_LOADING_TEXT,
  rowKey,
  UPLOAD_TIMEOUT_MS,
} from './componentRegister';
import {
  createRegisterController,
  discoverFailedText,
  listSourcesFailedText,
  pinFailedText,
  REGISTER_LABEL,
  SOURCE_CHANGED_TEXT,
  UNCHANGED_TEXT,
  type RegisterController,
} from './registerController';
import { acmeSource, pinnedPack, TEST_REF } from './registerTestData';

const BASE = '/api/projects/p1';
const JOB = 'project@1.0.0-r0123456789ab';
const STATUS_URL = `/api/packs/builds/${encodeURIComponent(JOB)}`;
const BADGE_KEY = rowKey('acme', 'src/vendor/acme/src/components/StatusBadge.tsx', 'StatusBadge');
const CARD_KEY = rowKey('acme', 'src/vendor/acme/src/components/Card.tsx', 'Card');

const answer = (status: number, body: unknown): PackFetchResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

interface Call {
  url: string;
  method: string;
  body: unknown;
  contentType: string | undefined;
}

interface Routes {
  sources?: () => PackFetchResponse | Promise<PackFetchResponse>;
  discover?: (name: string) => PackFetchResponse;
  upload?: () => PackFetchResponse | Promise<PackFetchResponse>;
  build?: () => PackFetchResponse;
  /** Each GET of the build takes the next one; the last repeats. */
  polls?: PackFetchResponse[];
}

function fakeServer(routes: Routes) {
  const calls: Call[] = [];
  let poll = 0;
  const fetch: PackAddFetch = async (url, init) => {
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({
      url,
      method,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : init?.body,
      contentType: headers['content-type'],
    });
    if (url === `${BASE}/sources` && method === 'GET') {
      return (routes.sources ?? (() => answer(200, { sources: ['acme'] })))();
    }
    const discover = /^\/api\/projects\/p1\/sources\/([^/]+)\/discover$/.exec(url);
    if (discover !== null) {
      return (routes.discover ?? (() => answer(200, acmeSource())))(discover[1]!);
    }
    if (url.startsWith(`${BASE}/sources/`) && method === 'POST') {
      return (routes.upload ?? (() => answer(200, acmeSource())))();
    }
    if (url === `${BASE}/pack/builds` && method === 'POST') {
      return (routes.build ?? (() => answer(202, { jobId: JOB, state: 'queued' })))();
    }
    if (url === STATUS_URL) {
      const polls = routes.polls ?? [succeededPoll()];
      const reply = polls[Math.min(poll, polls.length - 1)]!;
      poll += 1;
      return reply;
    }
    return answer(404, { error: 'NOT_FOUND' });
  };
  return {
    fetch,
    calls,
    posts: () => calls.filter((call) => call.method === 'POST'),
  };
}

const succeededPoll = (ref: PackRef = TEST_REF) =>
  answer(200, { state: 'succeeded', ref, log: '', dependencies: { clsx: '2.1.1' } });
const runningPoll = () => answer(200, { state: 'running', log: '' });

/** A page using StatusBadge from the pinned project pack (pinned at `ref`). */
function pinnedDocument(ref: PackRef): CanvasDocument {
  const doc = createEmptyDocument();
  const root = doc.nodes[Object.values(doc.pages)[0]!.root]!;
  doc.nodes['badge'] = {
    id: 'badge',
    kind: 'instance',
    component: { source: 'pack', pack: 'project', name: 'StatusBadge' },
    props: {},
    layout: { mode: 'none' },
    style: {},
    children: [],
  };
  root.children.push('badge');
  doc.packs = { project: ref };
  return doc;
}

const pinnedPackData = (): ComponentPack<null> =>
  ({
    id: 'project',
    version: TEST_REF.version,
    dependencies: {},
    components: pinnedPack().components,
  }) as unknown as ComponentPack<null>;

describe('createRegisterController', () => {
  let editor: EditorStore;
  let canvas: CanvasStore;
  let controller: RegisterController | undefined;
  let ops: Op[][];

  beforeEach(() => {
    vi.useFakeTimers();
    editor = createEditorStore();
    canvas = createCanvasStore();
    ops = [];
    editor.getState().subscribeOps((event) => {
      if (event.source === 'dispatch') ops.push(event.ops);
    });
  });

  afterEach(() => {
    controller?.dispose();
    controller = undefined;
    vi.useRealTimers();
  });

  /** Starts a controller (which loads the sources) and lets the answers come. */
  const start = async (routes: Routes = {}) => {
    const server = fakeServer(routes);
    controller = createRegisterController({
      editor,
      projectId: 'p1',
      fetch: server.fetch,
      canvasStore: canvas,
    });
    controller.start();
    await vi.advanceTimersByTimeAsync(0);
    return server;
  };
  const state = () => controller!.store.getState();
  /** Runs a build to the end: POST, then polls one second apart. */
  const settle = async () => {
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 5);
  };

  describe('sources', () => {
    it('lists each source with what discovery found, every component checked', async () => {
      const server = await start();
      expect(server.calls.map((call) => `${call.method} ${call.url}`)).toEqual([
        `GET ${BASE}/sources`,
        `GET ${BASE}/sources/acme/discover`,
      ]);
      expect(state().sources).toEqual({
        status: 'ready',
        message: null,
        entries: [{ name: 'acme', result: acmeSource(), error: null }],
      });
      expect(state().rows.map((row) => [row.name, row.checked])).toEqual([
        ['StatusBadge', true],
        ['Card', true],
      ]);
      expect(state().pinned).toBeNull();
    });

    it('says why the list or one source could not be read', async () => {
      await start({ sources: () => answer(500, {}) });
      expect(state().sources).toMatchObject({
        status: 'failed',
        message: listSourcesFailedText(500),
      });

      controller!.dispose();
      await start({
        sources: () => answer(200, { sources: ['acme', 'gone'] }),
        discover: (name) =>
          name === 'gone' ? answer(404, { error: 'SOURCE_NOT_FOUND' }) : answer(200, acmeSource()),
      });
      expect(state().sources.entries[1]).toEqual({
        name: 'gone',
        result: null,
        error: discoverFailedText(404),
      });
      expect(state().rows).toHaveLength(2);
    });

    it('is ready and empty with no sources', async () => {
      const server = await start({ sources: () => answer(200, { sources: [] }) });
      expect(state().sources).toEqual({ status: 'ready', message: null, entries: [] });
      expect(state().rows).toEqual([]);
      expect(server.calls).toHaveLength(1);
    });

    it('starts from the pinned project pack the canvas loaded', async () => {
      editor = createEditorStore({ doc: pinnedDocument(TEST_REF) });
      canvas.setState({ loadedPackData: [pinnedPackData()] });
      await start();
      expect(state().rows.map((row) => [row.name, row.checked, row.category])).toEqual([
        ['StatusBadge', true, '상태'],
        ['Card', false, 'acme'],
      ]);
    });
  });

  describe('upload', () => {
    const zip = new Blob(['PK'], { type: 'application/zip' });

    it('posts the file as application/zip and adds the source and its rows', async () => {
      const server = await start({ sources: () => answer(200, { sources: [] }) });
      await expect(controller!.upload('acme', zip)).resolves.toBe(true);
      const post = server.posts()[0]!;
      expect(post).toMatchObject({
        url: `${BASE}/sources/acme`,
        contentType: 'application/zip',
        body: zip,
      });
      expect(state().sources.entries.map((entry) => entry.name)).toEqual(['acme']);
      expect(state().rows).toHaveLength(2);
      expect(state().upload).toEqual({ busy: false, error: null });
    });

    it('replaces a source of the same name, with fresh rows', async () => {
      await start();
      controller!.setRow(CARD_KEY, { category: '바뀜' });
      const smaller = { ...acmeSource(), components: acmeSource().components.slice(0, 1) };
      controller!.dispose();
      await start({ upload: () => answer(200, smaller) });
      await controller!.upload('acme', zip);
      expect(state().sources.entries).toHaveLength(1);
      expect(state().rows.map((row) => row.name)).toEqual(['StatusBadge']);
    });

    it('shows the server error, and gives up after 120 s', async () => {
      await start({ upload: () => answer(400, { error: 'INVALID_ZIP' }) });
      await expect(controller!.upload('acme', zip)).resolves.toBe(false);
      expect(state().upload).toEqual({ busy: false, error: 'zip 파일을 읽지 못했습니다' });

      controller!.dispose();
      await start({ upload: () => new Promise<PackFetchResponse>(() => {}) });
      const pending = controller!.upload('acme', zip);
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
      expect(state().upload.busy).toBe(true);
      await vi.advanceTimersByTimeAsync(UPLOAD_TIMEOUT_MS - REQUEST_TIMEOUT_MS);
      await expect(pending).resolves.toBe(false);
      expect(state().upload.error).toBe('올리지 못했습니다(응답 없음)');
    });

    it('says a network error', async () => {
      await start({ upload: () => Promise.reject(new TypeError('offline')) });
      await controller!.upload('acme', zip);
      expect(state().upload.error).toBe('올리지 못했습니다(네트워크 오류)');
    });
  });

  describe('rows in use', () => {
    it('keeps a pinned component the document uses checked; others can be unchecked', async () => {
      editor = createEditorStore({ doc: pinnedDocument(TEST_REF) });
      canvas.setState({ loadedPackData: [pinnedPackData()] });
      await start();
      controller!.setRow(BADGE_KEY, { checked: false });
      expect(state().rows.find((row) => row.key === BADGE_KEY)!.checked).toBe(true);
      controller!.setRow(CARD_KEY, { checked: true });
      controller!.setRow(CARD_KEY, { checked: false });
      expect(state().rows.find((row) => row.key === CARD_KEY)!.checked).toBe(false);
      // Other fields of a row in use still change.
      controller!.setRow(BADGE_KEY, { label: '새 이름' });
      expect(state().rows.find((row) => row.key === BADGE_KEY)!.label).toBe('새 이름');
    });

    it('ignores an unknown row', async () => {
      await start();
      const before = state().rows;
      controller!.setRow('nope', { checked: false });
      expect(state().rows).toBe(before);
    });
  });

  describe('preview', () => {
    it('posts the checked rows, polls, and keeps the ref, the dependencies and a preview document', async () => {
      const server = await start({ polls: [runningPoll(), runningPoll(), succeededPoll()] });
      controller!.setRow(BADGE_KEY, { exposed: { text: true, tone: true, onClick: false } });
      controller!.setRow(CARD_KEY, { checked: false });
      const previewed = controller!.preview();
      await vi.advanceTimersByTimeAsync(0);
      expect(state().build).toEqual({ status: 'building' });
      await settle();
      await previewed;

      expect(server.posts()[0]).toMatchObject({
        url: `${BASE}/pack/builds`,
        contentType: 'application/json',
        body: {
          components: [
            {
              source: 'acme',
              file: 'src/vendor/acme/src/components/StatusBadge.tsx',
              name: 'StatusBadge',
              label: '상태 배지',
              category: 'acme',
              defaultSize: { width: 'hug', height: 'hug' },
              hiddenProps: ['onClick'],
            },
          ],
        },
      });
      expect(server.calls.filter((call) => call.url === STATUS_URL)).toHaveLength(3);
      const build = state().build;
      expect(build).toMatchObject({
        status: 'succeeded',
        ref: TEST_REF,
        dependencies: { clsx: '2.1.1' },
      });
      if (build.status !== 'succeeded') throw new Error('not succeeded');
      expect(build.preview.packs).toEqual({ project: TEST_REF });
    });

    it('leaves the project document, its history and the canvas packs alone', async () => {
      await start();
      const doc = editor.getState().doc;
      const packs = canvas.getState().packs;
      const previewed = controller!.preview();
      await settle();
      await previewed;
      expect(state().build.status).toBe('succeeded');
      expect(ops).toEqual([]);
      expect(editor.getState().doc).toBe(doc);
      expect(editor.getState().undoStack).toEqual([]);
      expect(canvas.getState().packs).toBe(packs);
    });

    it('shows a failed build with its code, message and log', async () => {
      await start({
        polls: [
          runningPoll(),
          answer(200, {
            state: 'failed',
            error: { code: 'BUNDLE_FAILED', message: 'esbuild exited with code 1' },
            log: 'x Could not resolve "clsx"',
          }),
        ],
      });
      const previewed = controller!.preview();
      await settle();
      await previewed;
      expect(state().build).toEqual({
        status: 'failed',
        text: '팩을 만들지 못했습니다: BUNDLE_FAILED — esbuild exited with code 1',
        log: 'x Could not resolve "clsx"',
      });
    });

    it('says why the request was refused: 400, 413, 503 and others', async () => {
      const cases: [PackFetchResponse, string][] = [
        [
          answer(400, { error: 'UNKNOWN_DEPENDENCY', file: 'a.tsx', package: 'clsx' }),
          'a.tsx이(가) 쓰는 clsx가 package.json dependencies에 없습니다',
        ],
        [
          answer(413, { error: 'PACK_SOURCE_TOO_LARGE', limit: 'files' }),
          '모은 소스가 너무 큽니다',
        ],
        [answer(503, { error: 'PACK_BUILDS_DISABLED' }), BUILDS_DISABLED_TEXT],
        [
          answer(404, { error: 'SOURCE_NOT_FOUND', source: 'acme' }),
          '팩 빌드 요청이 실패했습니다(404)',
        ],
        [answer(400, { error: 'NEW_CODE' }), '팩 빌드 요청이 실패했습니다(400)'],
      ];
      for (const [reply, text] of cases) {
        controller?.dispose();
        const server = await start({ build: () => reply });
        await controller!.preview();
        expect(state().build).toEqual({ status: 'failed', text, log: null });
        expect(server.calls.filter((call) => call.url === STATUS_URL)).toEqual([]);
      }
      expect(BUILDS_DISABLED_TEXT).toBe('이 서버는 팩 빌드가 꺼져 있습니다(REDIS_URL 없음)');
    });

    it('sends nothing while blocked or already building', async () => {
      const server = await start();
      controller!.setRow(BADGE_KEY, { checked: false });
      controller!.setRow(CARD_KEY, { checked: false });
      await controller!.preview();
      expect(server.posts()).toEqual([]);
      expect(state().build).toEqual({ status: 'idle' });

      controller!.setRow(CARD_KEY, { checked: true });
      void controller!.preview();
      void controller!.preview();
      await settle();
      expect(server.posts()).toHaveLength(1);
    });
  });

  describe('register', () => {
    const labels = () => editor.getState().undoStack.map((entry) => entry.label);

    it('pins the ref of a matching preview with one setPack op, without building again', async () => {
      const server = await start();
      const previewed = controller!.preview();
      await settle();
      await previewed;
      await expect(controller!.register()).resolves.toBe('pinned');
      expect(server.posts()).toHaveLength(1);
      expect(ops).toEqual([[{ t: 'setPack', id: 'project', ref: TEST_REF }]]);
      expect(labels()).toEqual([REGISTER_LABEL]);
      expect(editor.getState().doc.packs).toEqual({ project: TEST_REF });
    });

    it('builds first when the inputs changed since the preview', async () => {
      const other: PackRef = { ...TEST_REF, version: '1.0.0-rffffffffffff' };
      const server = await start({ polls: [succeededPoll(), succeededPoll(other)] });
      const previewed = controller!.preview();
      await settle();
      await previewed;
      controller!.setRow(CARD_KEY, { category: 'layout' });
      const registered = controller!.register();
      await vi.advanceTimersByTimeAsync(0);
      expect(state().build).toEqual({ status: 'building' });
      await settle();
      await expect(registered).resolves.toBe('pinned');
      expect(server.posts()).toHaveLength(2);
      expect(ops).toEqual([[{ t: 'setPack', id: 'project', ref: other }]]);
    });

    it('sends no op when the same version is pinned already', async () => {
      editor = createEditorStore({ doc: pinnedDocument(TEST_REF) });
      ops = [];
      editor.getState().subscribeOps((event) => {
        if (event.source === 'dispatch') ops.push(event.ops);
      });
      canvas.setState({ loadedPackData: [pinnedPackData()] });
      await start();
      const registered = controller!.register();
      await settle();
      await expect(registered).resolves.toBe('unchanged');
      expect(ops).toEqual([]);
      expect(state().notice).toBe(UNCHANGED_TEXT);
    });

    it('sends no op when the project changes during the build', async () => {
      await start({ polls: [runningPoll()] });
      const registered = controller!.register();
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS + 1);
      editor.getState().loadDocument(createEmptyDocument());
      await settle();
      await expect(registered).resolves.toBe('stale');
      expect(ops).toEqual([]);
      expect(editor.getState().undoStack).toEqual([]);
    });

    it('sends no op after the dialog is gone, nor when the build fails', async () => {
      await start({ polls: [runningPoll()] });
      const registered = controller!.register();
      await vi.advanceTimersByTimeAsync(0);
      controller!.dispose();
      await settle();
      await expect(registered).resolves.toBe('stale');

      await start({ build: () => answer(503, { error: 'PACK_BUILDS_DISABLED' }) });
      await expect(controller!.register()).resolves.toBe('failed');
      expect(ops).toEqual([]);
    });

    it('is blocked with nothing checked', async () => {
      const server = await start();
      controller!.setRow(BADGE_KEY, { checked: false });
      controller!.setRow(CARD_KEY, { checked: false });
      await expect(controller!.register()).resolves.toBe('blocked');
      expect(server.posts()).toEqual([]);
      expect(NOTHING_CHECKED).toBe('등록할 컴포넌트를 고르세요');
    });

    it('says why the op was refused, whether the error is a string or has a message', async () => {
      const refusals = [
        { ok: false, error: 'bad ref' },
        { ok: false, error: { message: 'bad ref' } },
      ];
      for (const refusal of refusals) {
        controller?.dispose();
        editor = createEditorStore();
        editor.setState({ dispatch: () => refusal } as never);
        await start();
        const registered = controller!.register();
        await settle();
        await expect(registered).resolves.toBe('failed');
        expect(state().notice).toBe(pinFailedText('bad ref'));
        expect(pinFailedText('bad ref')).toBe('팩을 고정하지 못했습니다: bad ref');
      }
    });
  });

  describe('register over another pinned version (T4.8)', () => {
    const OLD: PackRef = { ...TEST_REF, version: '1.0.0-r000000000000' };
    /** The built version: StatusBadge without `text`. */
    const newPackJson = () =>
      JSON.stringify({
        id: 'project',
        version: TEST_REF.version,
        dependencies: {},
        components: [
          {
            component: null,
            manifest: {
              name: 'StatusBadge',
              category: '상태',
              importPath: '@/vendor/acme/src/components/StatusBadge',
              props: { onClick: { type: 'event', signature: '() => void' } },
              style: { target: 'className' },
              defaultSize: { width: 120, height: 'hug' },
              canHaveChildren: false,
            },
          },
        ],
      });
    let packJson: { ok: boolean; status: number; body: string };

    const startPinned = async () => {
      const doc = pinnedDocument(OLD);
      doc.nodes['badge'] = { ...doc.nodes['badge']!, props: { text: '안녕' } };
      editor = createEditorStore({ doc });
      ops = [];
      editor.getState().subscribeOps((event) => {
        if (event.source === 'dispatch') ops.push(event.ops);
      });
      canvas.setState({ loadedPackData: [{ ...pinnedPackData(), version: OLD.version }] });
      packJson = { ok: true, status: 200, body: newPackJson() };
      const server = fakeServer({});
      controller = createRegisterController({
        editor,
        projectId: 'p1',
        fetch: server.fetch,
        canvasStore: canvas,
        packFetch: async () => ({
          ok: packJson.ok,
          status: packJson.status,
          text: async () => packJson.body,
        }),
      });
      controller.start();
      await vi.advanceTimersByTimeAsync(0);
    };

    it('opens the 팩 업그레이드 dialog instead of pinning; 업그레이드 pins with the cleanup as one 컴포넌트 등록 step', async () => {
      await startPinned();
      const registered = controller!.register();
      await settle();
      await expect(registered).resolves.toBe('upgrade');
      expect(ops).toEqual([]);
      expect(state().upgrade?.plan).toMatchObject({
        id: 'project',
        label: '프로젝트',
        from: OLD.version,
        to: TEST_REF.version,
      });
      expect(state().upgrade?.plan.diff.removedProps).toEqual([
        { component: 'StatusBadge', prop: 'text', type: 'text' },
      ]);

      await expect(controller!.confirmUpgrade()).resolves.toBe('pinned');
      expect(ops).toEqual([
        [
          { t: 'setPack', id: 'project', ref: TEST_REF },
          { t: 'setProps', id: 'badge', patch: { text: null } },
        ],
      ]);
      expect(editor.getState().undoStack.map((entry) => entry.label)).toEqual([REGISTER_LABEL]);
      expect(state().upgrade).toBeNull();
      expect(editor.getState().undo().ok).toBe(true);
      expect(editor.getState().doc.packs).toEqual({ project: OLD });
      expect(editor.getState().doc.nodes['badge']?.props).toEqual({ text: '안녕' });
    });

    it('says why when the new pack.json does not come, opening no dialog', async () => {
      await startPinned();
      packJson = { ok: false, status: 500, body: '' };
      const registered = controller!.register();
      await settle();
      await expect(registered).resolves.toBe('failed');
      expect(state().upgrade).toBeNull();
      expect(state().notice).toBe(pinFailedText('팩 파일을 가져오지 못했습니다(500)'));
      expect(ops).toEqual([]);
    });

    it('취소 closes the stacked dialog and pins nothing; confirm with no dialog open does nothing', async () => {
      await startPinned();
      const registered = controller!.register();
      await settle();
      await registered;
      controller!.cancelUpgrade();
      expect(state().upgrade).toBeNull();
      await expect(controller!.confirmUpgrade()).resolves.toBe('failed');
      expect(ops).toEqual([]);
      expect(editor.getState().doc.packs).toEqual({ project: OLD });
    });
  });

  describe('a source uploaded again', () => {
    const zip = new Blob(['PK'], { type: 'application/zip' });
    const other: PackRef = { ...TEST_REF, version: '1.0.0-rffffffffffff' };

    it('builds again on 등록 after a preview, and pins the new ref', async () => {
      const server = await start({ polls: [succeededPoll(), succeededPoll(other)] });
      const previewed = controller!.preview();
      await settle();
      await previewed;
      // Same name, same discovery result: only the zip's contents differ.
      await expect(controller!.upload('acme', zip)).resolves.toBe(true);
      const registered = controller!.register();
      await settle();
      await expect(registered).resolves.toBe('pinned');
      expect(server.posts().filter((call) => call.url === `${BASE}/pack/builds`)).toHaveLength(2);
      expect(ops).toEqual([[{ t: 'setPack', id: 'project', ref: other }]]);
    });

    it('throws away a preview whose build was running when the upload finished', async () => {
      const server = await start({
        polls: [runningPoll(), runningPoll(), succeededPoll(), succeededPoll(other)],
      });
      const previewed = controller!.preview();
      await vi.advanceTimersByTimeAsync(0);
      await controller!.upload('acme', zip);
      await settle();
      await previewed;
      expect(state().build).toEqual({ status: 'idle' });
      expect(state().notice).toBe(SOURCE_CHANGED_TEXT);

      const registered = controller!.register();
      await settle();
      await expect(registered).resolves.toBe('pinned');
      expect(server.posts().filter((call) => call.url === `${BASE}/pack/builds`)).toHaveLength(2);
      expect(ops).toEqual([[{ t: 'setPack', id: 'project', ref: other }]]);
    });

    it('pins nothing when the upload finishes while 등록 waits for an edit to end', async () => {
      await start();
      const previewed = controller!.preview();
      await settle();
      await previewed;
      expect(editor.getState().beginTransaction('drag')).toEqual({ ok: true });
      const registered = controller!.register();
      await vi.advanceTimersByTimeAsync(0);
      await controller!.upload('acme', zip);
      expect(editor.getState().commitTransaction()).toEqual({ ok: true });
      await expect(registered).resolves.toBe('changed');
      expect(ops).toEqual([]);
      expect(state().notice).toBe(SOURCE_CHANGED_TEXT);
    });

    it('drops the old preview and package list as soon as the upload is stored', async () => {
      await start();
      const previewed = controller!.preview();
      await settle();
      await previewed;
      expect(state().build.status).toBe('succeeded');
      await controller!.upload('acme', zip);
      expect(state().build).toEqual({ status: 'idle' });
    });

    it('keeps the build of an upload that failed', async () => {
      await start({ upload: () => answer(400, { error: 'INVALID_ZIP' }) });
      const previewed = controller!.preview();
      await settle();
      await previewed;
      await controller!.upload('acme', zip);
      expect(state().build.status).toBe('succeeded');
    });

    it('pins nothing when the upload finishes while 등록 builds', async () => {
      await start({ polls: [runningPoll(), runningPoll(), succeededPoll()] });
      const registered = controller!.register();
      await vi.advanceTimersByTimeAsync(0);
      expect(state().build).toEqual({ status: 'building' });
      await controller!.upload('acme', zip);
      // The build keeps going; its end is not of what is stored now.
      expect(state().build).toEqual({ status: 'building' });
      await settle();
      await expect(registered).resolves.toBe('changed');
      expect(ops).toEqual([]);
      expect(state().build).toEqual({ status: 'idle' });
      expect(state().notice).toBe(SOURCE_CHANGED_TEXT);
      expect(SOURCE_CHANGED_TEXT).toBe('소스가 바뀌었습니다. 미리보기를 다시 하세요');
    });
  });

  describe('a pinned project pack not loaded yet', () => {
    const PACK_LOADING = { project: { state: 'loading' as const } };

    beforeEach(() => {
      editor = createEditorStore({ doc: pinnedDocument(TEST_REF) });
    });

    it('blocks 미리보기 and 등록 while the pack loads, and after it failed', async () => {
      canvas.setState({ packs: PACK_LOADING });
      const server = await start();
      expect(state().pinnedBlock).toBe(PINNED_LOADING_TEXT);
      expect(PINNED_LOADING_TEXT).toBe('고정된 프로젝트 팩을 불러오는 중입니다');
      await controller!.preview();
      await expect(controller!.register()).resolves.toBe('blocked');
      expect(server.posts()).toEqual([]);

      canvas.setState({ packs: { project: { state: 'failed', message: 'x' } } });
      expect(state().pinnedBlock).toBe(PINNED_FAILED_TEXT);
      expect(PINNED_FAILED_TEXT).toBe('고정된 프로젝트 팩을 불러오지 못했습니다');
      await expect(controller!.register()).resolves.toBe('blocked');
      expect(server.posts()).toEqual([]);
    });

    it('starts the rows from the pack when it arrives, keeping rows the user changed', async () => {
      canvas.setState({ packs: PACK_LOADING });
      await start();
      expect(state().rows.map((row) => [row.name, row.checked, row.category])).toEqual([
        ['StatusBadge', true, 'acme'],
        ['Card', true, 'acme'],
      ]);
      controller!.setRow(CARD_KEY, { category: '내 분류' });

      canvas.setState({
        packs: { project: { state: 'loaded' } },
        loadedPackData: [pinnedPackData()],
      });
      expect(state().pinnedBlock).toBeNull();
      expect(state().pinned).not.toBeNull();
      expect(state().rows.map((row) => [row.name, row.checked, row.category])).toEqual([
        ['StatusBadge', true, '상태'],
        ['Card', true, '내 분류'],
      ]);
      // StatusBadge is in use now that the pack says what the document uses.
      controller!.setRow(BADGE_KEY, { checked: false });
      expect(state().rows.find((row) => row.key === BADGE_KEY)!.checked).toBe(true);
    });

    it('blocks nothing when no project pack is pinned', async () => {
      editor = createEditorStore();
      await start();
      expect(state().pinnedBlock).toBeNull();
    });
  });
});
