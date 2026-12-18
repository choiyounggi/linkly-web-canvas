// "팩 추가": asks the server to build a pack (POST /api/packs/builds), polls the
// build once a second for up to 10 minutes, and pins the result with one
// setPack op dispatched like any edit (undo, autosave). The canvas then loads
// it through the pack sync (runtimeBridge). One adder per editor store, so a
// build keeps going while the panel or the left panel is closed.
import type { PackRef } from '@linkly/ir';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { EditorStore } from '../store';

export const POLL_INTERVAL_MS = 1000;
export const BUILD_TIMEOUT_MS = 10 * 60 * 1000;
/** One request (POST, one poll, the list) with no answer by then is given up. */
export const REQUEST_TIMEOUT_MS = 30_000;
export const PACK_API_BASE = '/api';

/** An HTTP status; null: the request failed (network); 'timeout': no answer in REQUEST_TIMEOUT_MS. */
export type RequestStatus = number | null | 'timeout';

const statusText = (status: RequestStatus): string =>
  status === null ? '네트워크 오류' : status === 'timeout' ? '응답 없음' : String(status);

export const BUILDS_DISABLED_TEXT = '이 서버는 팩 빌드가 꺼져 있습니다(REDIS_URL 없음)';
export const BUILD_TIMEOUT_TEXT = '빌드가 10분 안에 끝나지 않았습니다';
export const requestFailedText = (status: RequestStatus): string =>
  `팩 빌드 요청이 실패했습니다(${statusText(status)})`;
export const buildFailedText = (code: string, message: string): string =>
  `팩을 만들지 못했습니다: ${code} — ${message}`;
export const listFailedText = (status: RequestStatus): string =>
  `팩 목록을 불러오지 못했습니다(${statusText(status)})`;
export const pinFailedText = (reason: string): string => `팩을 고정하지 못했습니다: ${reason}`;

/** One row of `GET /api/packs/adapters`. */
export interface AdapterSummary {
  id: string;
  adapterVersion: string;
  version: string;
  components: number;
  label: string;
}

export interface PackAdderState {
  /** idle: never asked. The adapters of the last answer stay while a new request runs. */
  list: {
    status: 'idle' | 'loading' | 'ready' | 'failed';
    adapters: readonly AdapterSummary[];
    /** Set while status is 'failed'. */
    message: string | null;
  };
  /** Adapter ids with a build on the way. */
  building: Readonly<Record<string, true>>;
  /** Why the last try of an adapter failed, by id. */
  errors: Readonly<Record<string, string>>;
  /** The last build request was refused with 503 PACK_BUILDS_DISABLED. */
  buildsDisabled: boolean;
}

export interface PackFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}
export type PackAddFetch = (url: string, init?: RequestInit) => Promise<PackFetchResponse>;

export interface PackAdderTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface CreatePackAdderOptions {
  editor: EditorStore;
  fetch: PackAddFetch;
  base?: string;
  timers?: PackAdderTimers;
  now?: () => number;
}

export interface PackAdder {
  store: StoreApi<PackAdderState>;
  /** Asks the server for the adapters again. Never rejects. */
  loadAdapters(): Promise<void>;
  /** Builds and pins adapter `id`; nothing when it is pinned or building. Never rejects. */
  add(id: string): Promise<void>;
  /** Stops every build without pinning and stops listening to the editor. */
  dispose(): void;
}

/** What a row shows: `doc.packs` decides "추가됨", whatever version is pinned. */
export type PackRowStatus = 'idle' | 'building' | 'added';

export function packRowStatus(
  id: string,
  packs: Readonly<Record<string, PackRef>> | undefined,
  building: Readonly<Record<string, true>>,
): PackRowStatus {
  if (packs !== undefined && Object.hasOwn(packs, id)) return 'added';
  return Object.hasOwn(building, id) ? 'building' : 'idle';
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function parseAdapters(body: unknown): AdapterSummary[] | null {
  if (!isRecord(body) || !Array.isArray(body['adapters'])) return null;
  const rows: AdapterSummary[] = [];
  for (const row of body['adapters'] as unknown[]) {
    if (
      !isRecord(row) ||
      typeof row['id'] !== 'string' ||
      typeof row['adapterVersion'] !== 'string' ||
      typeof row['version'] !== 'string' ||
      typeof row['components'] !== 'number' ||
      typeof row['label'] !== 'string'
    ) {
      return null;
    }
    rows.push({
      id: row['id'],
      adapterVersion: row['adapterVersion'],
      version: row['version'],
      components: row['components'],
      label: row['label'],
    });
  }
  return rows;
}

/** The answer's JSON, or undefined when it is not JSON. */
async function readJson(response: PackFetchResponse): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/** Not a full PackRef check: the setPack op checks the ref and refuses a bad one. */
const refOf = (body: unknown): PackRef | undefined =>
  isRecord(body) && isRecord(body['ref']) ? (body['ref'] as unknown as PackRef) : undefined;

/** How one build ended. stale: the project changed meanwhile, so nothing is pinned or shown. */
type BuildEnd =
  | { kind: 'ref'; ref: PackRef }
  | { kind: 'error'; text: string }
  | { kind: 'disabled' }
  | { kind: 'stale' };

const omitKey = <T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> => {
  const next = { ...record };
  delete next[key];
  return next;
};

export function createPackAdder({
  editor,
  fetch,
  base = PACK_API_BASE,
  timers = {
    setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
  now = () => Date.now(),
}: CreatePackAdderOptions): PackAdder {
  const store = createStore<PackAdderState>()(() => ({
    list: { status: 'idle', adapters: [], message: null },
    building: {},
    errors: {},
    buildsDisabled: false,
  }));
  /** +1 for every loaded document (another project, or a reload) and on dispose. */
  let generation = 0;
  let listRequest = 0;
  const sleeps = new Set<{ handle: unknown; resolve: () => void }>();
  /** Requests on their way; aborted when the project changes. */
  const requests = new Set<AbortController>();

  const stale = (started: number): boolean => started !== generation;

  /** Ends every wait and request in flight; each build then sees it is stale. */
  const stopAll = (): void => {
    for (const sleep of sleeps) {
      timers.clearTimeout(sleep.handle);
      sleep.resolve();
    }
    sleeps.clear();
    for (const controller of [...requests]) controller.abort();
  };

  const stopEditor = editor.subscribe((state, previous) => {
    // Only loadDocument replaces the doc and leaves docVersion at 0 (every op adds 1).
    if (state.doc === previous.doc || state.docVersion !== 0) return;
    generation += 1;
    stopAll();
    store.setState({ errors: {}, buildsDisabled: false });
  });

  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const entry = {
        handle: undefined as unknown,
        resolve: () => resolve(),
      };
      entry.handle = timers.setTimeout(() => {
        sleeps.delete(entry);
        resolve();
      }, ms);
      sleeps.add(entry);
    });

  /** Waits until no drag or other transaction is open, so the op becomes its own undo step. */
  const noTransaction = (): Promise<void> =>
    new Promise((resolve) => {
      if (editor.getState().transaction === null) {
        resolve();
        return;
      }
      const stop = editor.subscribe((state) => {
        if (state.transaction !== null) return;
        stop();
        resolve();
      });
    });

  const request = async (
    url: string,
    init?: RequestInit,
  ): Promise<{ status: RequestStatus; ok: boolean; body: unknown }> => {
    // The adder's own timer rather than AbortSignal.timeout: the same 30 s abort, and
    // it follows the timers the adder is given (tests run them as fake timers).
    const controller = new AbortController();
    let timedOut = false;
    const timer = timers.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);
    requests.add(controller);
    // Settles the request even when a fetch ignores its signal.
    const aborted = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener('abort', () => reject(new Error('aborted')), {
        once: true,
      });
    });
    try {
      const response = await Promise.race([
        fetch(url, { ...init, signal: controller.signal }),
        aborted,
      ]);
      const body = await Promise.race([readJson(response), aborted]);
      return { status: response.status, ok: response.ok, body };
    } catch {
      return { status: timedOut ? 'timeout' : null, ok: false, body: undefined };
    } finally {
      timers.clearTimeout(timer);
      requests.delete(controller);
    }
  };

  const disabledAnswer = (status: RequestStatus, body: unknown): boolean =>
    status === 503 && isRecord(body) && body['error'] === 'PACK_BUILDS_DISABLED';

  const build = async (id: string, started: number): Promise<BuildEnd> => {
    const posted = await request(`${base}/packs/builds`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ adapter: id }),
    });
    if (stale(started)) return { kind: 'stale' };
    if (disabledAnswer(posted.status, posted.body)) return { kind: 'disabled' };
    store.setState({ buildsDisabled: false });
    if (!posted.ok) return { kind: 'error', text: requestFailedText(posted.status) };
    const body = posted.body;
    if (posted.status === 200 && isRecord(body) && body['state'] === 'succeeded') {
      const ref = refOf(body);
      if (ref !== undefined) return { kind: 'ref', ref };
    }
    if (posted.status !== 202 || !isRecord(body) || typeof body['jobId'] !== 'string') {
      return { kind: 'error', text: requestFailedText(posted.status) };
    }
    const statusUrl = `${base}/packs/builds/${encodeURIComponent(body['jobId'])}`;
    const deadline = now() + BUILD_TIMEOUT_MS;
    for (;;) {
      await sleep(POLL_INTERVAL_MS);
      if (stale(started)) return { kind: 'stale' };
      if (now() >= deadline) return { kind: 'error', text: BUILD_TIMEOUT_TEXT };
      const polled = await request(statusUrl);
      if (stale(started)) return { kind: 'stale' };
      if (disabledAnswer(polled.status, polled.body)) return { kind: 'disabled' };
      if (!polled.ok || !isRecord(polled.body)) {
        return { kind: 'error', text: requestFailedText(polled.status) };
      }
      const status = polled.body;
      if (status['state'] === 'succeeded') {
        const ref = refOf(status);
        if (ref !== undefined) return { kind: 'ref', ref };
        return { kind: 'error', text: requestFailedText(polled.status) };
      }
      if (status['state'] === 'failed') {
        const error = isRecord(status['error']) ? status['error'] : {};
        const code = typeof error['code'] === 'string' ? error['code'] : 'INTERNAL_ERROR';
        const message = typeof error['message'] === 'string' ? error['message'] : '';
        return { kind: 'error', text: buildFailedText(code, message) };
      }
    }
  };

  /** Pins `ref` as one undoable edit; the error text when the op is refused. */
  const pin = async (id: string, ref: PackRef, started: number): Promise<BuildEnd> => {
    await noTransaction();
    if (stale(started)) return { kind: 'stale' };
    const result = editor
      .getState()
      .dispatch({ t: 'setPack', id, ref }, { label: `팩 추가: ${id}` });
    if (result.ok) return { kind: 'ref', ref };
    const reason = typeof result.error === 'string' ? result.error : result.error.message;
    return { kind: 'error', text: pinFailedText(reason) };
  };

  return {
    store,

    async loadAdapters() {
      const mine = ++listRequest;
      store.setState((state) => ({ list: { ...state.list, status: 'loading', message: null } }));
      const answer = await request(`${base}/packs/adapters`);
      if (mine !== listRequest) return;
      const adapters = answer.ok ? parseAdapters(answer.body) : null;
      store.setState((state) =>
        adapters === null
          ? {
              list: {
                ...state.list,
                status: 'failed',
                message: listFailedText(answer.status),
              },
            }
          : { list: { status: 'ready', adapters, message: null } },
      );
    },

    async add(id) {
      const { building } = store.getState();
      if (packRowStatus(id, editor.getState().doc.packs, building) !== 'idle') return;
      const started = generation;
      store.setState((state) => ({
        building: { ...state.building, [id]: true },
        errors: omitKey(state.errors, id),
      }));
      let end = await build(id, started);
      if (end.kind === 'ref') end = await pin(id, end.ref, started);
      store.setState((state) => ({
        building: omitKey(state.building, id),
        ...(end.kind === 'error' && { errors: { ...state.errors, [id]: end.text } }),
        ...(end.kind === 'disabled' && { buildsDisabled: true }),
      }));
    },

    dispose() {
      generation += 1;
      stopAll();
      stopEditor();
    },
  };
}

const adders = new WeakMap<EditorStore, PackAdder>();

/**
 * The adder of `editor`, made on first use with `options` (tests pass a fake
 * fetch and timers this way); later calls ignore `options`.
 */
export function getPackAdder(
  editor: EditorStore,
  options: Omit<CreatePackAdderOptions, 'editor'> = {
    fetch: (url, init) => globalThis.fetch(url, init),
  },
): PackAdder {
  let adder = adders.get(editor);
  if (adder === undefined) {
    adder = createPackAdder({ editor, ...options });
    adders.set(editor, adder);
  }
  return adder;
}
