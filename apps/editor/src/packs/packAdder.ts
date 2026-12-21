// "팩 추가": asks the server to build a pack (POST /api/packs/builds), polls the
// build once a second for up to 10 minutes, and pins the result with one
// setPack op dispatched like any edit (undo, autosave). The canvas then loads
// it through the pack sync (runtimeBridge). One adder per editor store, so a
// build keeps going while the panel or the left panel is closed.
import type { PackRef } from '@linkly/ir';
import type { ComponentPack } from '@linkly/registry';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { canvasStore as defaultCanvasStore, type CanvasStore } from '../canvas/canvasStore';
import { fetchPackData, type PackFetch } from '../canvas/packFiles';
import type { EditorStore } from '../store';
import {
  dispatchUpgrade,
  planUpgrade,
  removedBlockText,
  upgradeLabel,
  type UpgradePlan,
} from './packUpgrade';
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
  /** A built new version waiting in the 팩 업그레이드 dialog; null: none. */
  upgrade: {
    plan: UpgradePlan;
    /** 업그레이드 was pressed and the dispatch has not finished. */
    busy: boolean;
    /** Why the last 업그레이드 was refused. */
    failure: string | null;
  } | null;
}

export interface CreatePackAdderOptions {
  editor: EditorStore;
  fetch: PackAddFetch;
  /** Where the pinned version's pack.json comes from, for an upgrade. */
  canvasStore?: CanvasStore;
  /** Fetches a new version's pack.json. Default: the window's fetch. */
  packFetch?: PackFetch;
  base?: string;
  timers?: PackAdderTimers;
  now?: () => number;
}

export interface PackAdder {
  store: StoreApi<PackAdderState>;
  /** The canvas store whose loaded pack data an upgrade compares with. */
  canvasStore: CanvasStore;
  /** Asks the server for the adapters again. Never rejects. */
  loadAdapters(): Promise<void>;
  /** Builds and pins adapter `id`; nothing when it is pinned or building. Never rejects. */
  add(id: string): Promise<void>;
  /**
   * Builds the listed version of pinned adapter `id`, fetches its pack.json
   * and opens the 팩 업그레이드 dialog (`upgrade`). Nothing unless the row
   * shows 업그레이드 and the pinned version's data is loaded. Never rejects.
   */
  upgrade(id: string): Promise<void>;
  /** 업그레이드 in the dialog: the one dispatch; the dialog closes when it went out. */
  confirmUpgrade(): Promise<void>;
  /** 취소 in the dialog. */
  cancelUpgrade(): void;
  /** Stops every build without pinning and stops listening to the editor. */
  dispose(): void;
}

/**
 * What a row shows: a pin at the listed version and adapter is "추가됨", a
 * pin at another one "업그레이드". `latest` absent: any pin is "추가됨".
 */
export type PackRowStatus = 'idle' | 'building' | 'added' | 'upgrade';

export function packRowStatus(
  id: string,
  packs: Readonly<Record<string, PackRef>> | undefined,
  building: Readonly<Record<string, true>>,
  latest?: Pick<AdapterSummary, 'version' | 'adapterVersion'>,
): PackRowStatus {
  if (Object.hasOwn(building, id)) return 'building';
  const ref = packs !== undefined && Object.hasOwn(packs, id) ? packs[id] : undefined;
  if (ref === undefined) return 'idle';
  return latest !== undefined &&
    (ref.version !== latest.version || ref.adapter !== latest.adapterVersion)
    ? 'upgrade'
    : 'added';
}

export const PINNED_LOADING_TEXT = '고정된 팩을 불러오는 중입니다';

/** The pinned version's pack.json, once the canvas loaded it. */
export const loadedPack = (canvas: CanvasStore, id: string): ComponentPack<null> | undefined =>
  canvas.getState().loadedPackData.find((data) => data.id === id);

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
  canvasStore = defaultCanvasStore,
  packFetch = (url) => globalThis.fetch(url),
  base = PACK_API_BASE,
  timers = defaultTimers,
  now = () => Date.now(),
}: CreatePackAdderOptions): PackAdder {
  const store = createStore<PackAdderState>()(() => ({
    list: { status: 'idle', adapters: [], message: null },
    building: {},
    errors: {},
    buildsDisabled: false,
    upgrade: null,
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
    // A plan for another document's nodes: the dialog closes.
    store.setState({ errors: {}, buildsDisabled: false, upgrade: null });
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
    canvasStore,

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

    async upgrade(id) {
      const adapter = store.getState().list.adapters.find((row) => row.id === id);
      if (adapter === undefined) return;
      const { building } = store.getState();
      if (packRowStatus(id, editor.getState().doc.packs, building, adapter) !== 'upgrade') return;
      const before = loadedPack(canvasStore, id);
      if (before === undefined || store.getState().upgrade !== null) return;
      const started = generation;
      store.setState((state) => ({
        building: { ...state.building, [id]: true },
        errors: omitKey(state.errors, id),
      }));
      let end = await build(id, started);
      let plan: UpgradePlan | null = null;
      if (end.kind === 'ref') {
        const ref = end.ref;
        const fetched = await fetchPackData(id, ref, packFetch);
        if (stale(started)) end = { kind: 'stale' };
        else if (!fetched.ok) end = { kind: 'error', text: fetched.reason };
        else plan = planUpgrade({ id, label: adapter.label, ref, before, after: fetched.data });
      }
      const failed = end;
      store.setState((state) => ({
        building: omitKey(state.building, id),
        ...(failed.kind === 'error' && { errors: { ...state.errors, [id]: failed.text } }),
        ...(failed.kind === 'disabled' && { buildsDisabled: true }),
        ...(plan !== null && { upgrade: { plan, busy: false, failure: null } }),
      }));
    },

    async confirmUpgrade() {
      const open = store.getState().upgrade;
      if (open === null || open.busy) return;
      const { plan } = open;
      const started = generation;
      store.setState({ upgrade: { ...open, busy: true, failure: null } });
      const result = await dispatchUpgrade(editor, plan, upgradeLabel(plan.id, plan.from, plan.to));
      if (stale(started)) return;
      store.setState({
        upgrade: result.ok
          ? null
          : {
              plan,
              busy: false,
              failure:
                'blocked' in result
                  ? removedBlockText(result.blocked)
                  : pinFailedText(result.reason),
            },
      });
    },

    cancelUpgrade() {
      store.setState({ upgrade: null });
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
