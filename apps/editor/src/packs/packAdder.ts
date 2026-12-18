// "팩 추가": asks the server to build a pack (POST /api/packs/builds), polls the
// build once a second for up to 10 minutes, and pins the result with one
// setPack op dispatched like any edit (undo, autosave). The canvas then loads
// it through the pack sync (runtimeBridge). One adder per editor store, so a
// build keeps going while the panel or the left panel is closed.
import type { PackRef } from '@linkly/ir';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { EditorStore } from '../store';
import {
  buildFailedText,
  createRequestPool,
  defaultTimers,
  disabledAnswer,
  isRecord,
  noTransaction,
  onDocumentReplaced,
  PACK_API_BASE,
  pollBuild,
  refOf,
  requestFailedText,
  statusText,
  type PackAddFetch,
  type PackAdderTimers,
  type RequestStatus,
} from './buildRequests';

export {
  BUILD_TIMEOUT_MS,
  BUILD_TIMEOUT_TEXT,
  BUILDS_DISABLED_TEXT,
  buildFailedText,
  PACK_API_BASE,
  POLL_INTERVAL_MS,
  REQUEST_TIMEOUT_MS,
  requestFailedText,
  type PackAddFetch,
  type PackAdderTimers,
  type PackFetchResponse,
  type RequestStatus,
} from './buildRequests';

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
  timers = defaultTimers,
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
  /** Waits and requests on their way; all stopped when the project changes. */
  const pool = createRequestPool(fetch, timers);
  const { request } = pool;

  const stale = (started: number): boolean => started !== generation;

  const stopEditor = onDocumentReplaced(editor, () => {
    generation += 1;
    // Each build then sees it is stale.
    pool.stopAll();
    store.setState({ errors: {}, buildsDisabled: false });
  });

  const build = async (id: string, started: number): Promise<BuildEnd> => {
    const posted = await request(`${base}/packs/builds`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ adapter: id }),
    });
    if (stale(started)) return { kind: 'stale' };
    if (disabledAnswer(posted)) return { kind: 'disabled' };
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
    const end = await pollBuild({
      pool,
      base,
      jobId: body['jobId'],
      now,
      stale: () => stale(started),
    });
    switch (end.kind) {
      case 'succeeded':
        return { kind: 'ref', ref: end.ref };
      case 'failed':
        return { kind: 'error', text: buildFailedText(end.code, end.message) };
      default:
        return end;
    }
  };

  /** Pins `ref` as one undoable edit; the error text when the op is refused. */
  const pin = async (id: string, ref: PackRef, started: number): Promise<BuildEnd> => {
    await noTransaction(editor);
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
      pool.stopAll();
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
