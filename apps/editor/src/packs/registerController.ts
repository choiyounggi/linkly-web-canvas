// "컴포넌트 등록"'s requests and state: the project's sources and what was
// discovered in them, uploads, pack builds (미리보기) and pinning the built
// `project` pack (등록) with one setPack op dispatched like any edit (undo,
// autosave). One controller per opened dialog; dispose() stops everything.
import type { CanvasDocument, PackRef } from '@linkly/ir';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { canvasStore as defaultCanvasStore, type CanvasStore } from '../canvas/canvasStore';
import { fetchPackData, type PackFetch } from '../canvas/packFiles';
import { PROJECT_PACK_ID, PROJECT_PACK_NAME } from '../palette/paletteSource';
import type { EditorStore } from '../store';
import {
  buildFailedText,
  BUILDS_DISABLED_TEXT,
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
} from './buildRequests';
import {
  buildRequestBody,
  buildRequestErrorText,
  initialRows,
  previewDocument,
  parseSourceList,
  parseSourceResult,
  PINNED_LOADING_TEXT,
  pinnedPackBlock,
  pinnedProjectPack,
  projectUsageCounts,
  rowUsage,
  submitBlock,
  UPLOAD_TIMEOUT_MS,
  uploadErrorText,
  type BuildRequestBody,
  type PinnedPack,
  type RowInput,
  type SourceResult,
} from './componentRegister';
import { dispatchUpgrade, planUpgrade, removedBlockText, type UpgradePlan } from './packUpgrade';

export const REGISTER_LABEL = '컴포넌트 등록';
export const UNCHANGED_TEXT = '바뀐 것이 없습니다';
export const listSourcesFailedText = (status: Parameters<typeof statusText>[0]): string =>
  `소스 목록을 불러오지 못했습니다(${statusText(status)})`;
export const discoverFailedText = (status: Parameters<typeof statusText>[0]): string =>
  `소스를 읽지 못했습니다(${statusText(status)})`;
export const pinFailedText = (reason: string): string => `팩을 고정하지 못했습니다: ${reason}`;
export const SOURCE_CHANGED_TEXT = '소스가 바뀌었습니다. 미리보기를 다시 하세요';

/** One source: what discovery found in it, or why it could not be read. */
export interface SourceEntry {
  name: string;
  result: SourceResult | null;
  error: string | null;
}

export type BuildState =
  | { status: 'idle' }
  | { status: 'building' }
  | {
      status: 'succeeded';
      /**
       * The request body and the revisions of the sources it uses, as JSON: a
       * later request with the same key reuses `ref`. A re-uploaded source has
       * the same body but a new revision.
       */
      key: string;
      body: BuildRequestBody;
      ref: PackRef;
      dependencies: Readonly<Record<string, string>>;
      /** The throwaway document the preview iframe draws. */
      preview: CanvasDocument;
    }
  | { status: 'failed'; text: string; log: string | null };

export interface RegisterState {
  sources: {
    status: 'loading' | 'ready' | 'failed';
    /** Set while status is 'failed'. */
    message: string | null;
    entries: readonly SourceEntry[];
  };
  rows: readonly RowInput[];
  /** The pinned project pack the rows started from; null when none is pinned (or loaded). */
  pinned: PinnedPack | null;
  /**
   * Set while the document pins a project pack whose pack.json the canvas has
   * not loaded (loading or failed): 미리보기 and 등록 wait, since the rows
   * cannot tell what the document uses.
   */
  pinnedBlock: string | null;
  upload: { busy: boolean; error: string | null };
  build: BuildState;
  /** A message under 등록: 바뀐 것이 없습니다, a changed source, or why the pin was refused. */
  notice: string | null;
  /**
   * 등록 of a new version over a pinned project pack: the 팩 업그레이드
   * dialog, stacked on this one, until 업그레이드 or 취소. null: none.
   */
  upgrade: { plan: UpgradePlan; busy: boolean; failure: string | null } | null;
}

/** The fields of a row the user edits. */
export type RowPatch = Partial<
  Pick<RowInput, 'checked' | 'label' | 'category' | 'width' | 'height' | 'exposed'>
>;

/**
 * pinned: the op went out. unchanged: the same version is pinned. changed: a
 * source was uploaded again meanwhile, so the build is not of what is stored
 * now. stale: the project changed. upgrade: another version is pinned, so the
 * 팩 업그레이드 dialog opened (`upgrade`) and confirmUpgrade pins.
 */
export type RegisterOutcome =
  'pinned' | 'unchanged' | 'changed' | 'blocked' | 'failed' | 'stale' | 'upgrade';

export interface RegisterController {
  store: StoreApi<RegisterState>;
  /** Asks for the sources and discovers each. Never rejects. */
  loadSources(): Promise<void>;
  /** Uploads `file` as source `name`; true when it was stored. Never rejects. */
  upload(name: string, file: Blob): Promise<boolean>;
  /** Changes a row; unchecking a row the document uses is ignored. */
  setRow(key: string, patch: RowPatch): void;
  /** Builds the checked rows (미리보기). Nothing while blocked or building. Never rejects. */
  preview(): Promise<void>;
  /**
   * Builds when no matching preview did, then pins the result, or opens the
   * 팩 업그레이드 dialog when another version is pinned. Never rejects.
   */
  register(): Promise<RegisterOutcome>;
  /** 업그레이드 in the stacked dialog: pinned (both dialogs close), or why not. Never rejects. */
  confirmUpgrade(): Promise<'pinned' | 'failed' | 'stale'>;
  /** 취소 in the stacked dialog: back to 컴포넌트 등록. */
  cancelUpgrade(): void;
  /**
   * Starts listening to the editor (another document drops all work) and loads
   * the sources. May run again after dispose: StrictMode mounts twice.
   */
  start(): void;
  /** Stops every request and wait and stops listening; nothing is pinned afterwards. */
  dispose(): void;
}

export interface CreateRegisterControllerOptions {
  editor: EditorStore;
  projectId: string;
  fetch: PackAddFetch;
  /** Where the pinned project pack's pack.json comes from. */
  canvasStore?: CanvasStore;
  /** Fetches a new version's pack.json for an upgrade. Default: the window's fetch. */
  packFetch?: PackFetch;
  base?: string;
  timers?: PackAdderTimers;
  now?: () => number;
}

export function createRegisterController({
  editor,
  projectId,
  fetch,
  canvasStore = defaultCanvasStore,
  packFetch = (url) => globalThis.fetch(url),
  base = PACK_API_BASE,
  timers = defaultTimers,
  now = () => Date.now(),
}: CreateRegisterControllerOptions): RegisterController {
  const store = createStore<RegisterState>()(() => ({
    sources: { status: 'loading', message: null, entries: [] },
    rows: [],
    pinned: null,
    pinnedBlock: null,
    upload: { busy: false, error: null },
    build: { status: 'idle' },
    notice: null,
    upgrade: null,
  }));
  const pool = createRequestPool(fetch, timers);
  /** +1 when the editor loads another document and on dispose: work started before is dropped. */
  let generation = 0;
  let stopListening: (() => void) | null = null;
  /** Source name → +1 every time its contents are read again (load, upload). */
  const revisions = new Map<string, number>();
  /** Rows the user changed: the pinned pack arriving late does not overwrite them. */
  const edited = new Set<string>();

  const bumpRevision = (name: string): void => {
    revisions.set(name, (revisions.get(name) ?? 0) + 1);
  };

  /** What a build of `body` stands for: the request and the revision of every source it uses. */
  const buildKey = (body: BuildRequestBody): string => {
    const used = [...new Set(body.components.map((component) => component.source))].sort();
    return JSON.stringify([body, used.map((name) => [name, revisions.get(name) ?? 0])]);
  };

  /**
   * Follows the pinned project pack: blocks while its pack.json is missing and,
   * once it arrives, starts the rows from it (decision 6), except rows the user
   * already changed.
   */
  const syncPinned = (): void => {
    const doc = editor.getState().doc;
    const { packs, loadedPackData } = canvasStore.getState();
    const state = store.getState();
    const pinnedBlock = pinnedPackBlock(doc, packs, loadedPackData);
    const patch: Partial<RegisterState> = {};
    if (pinnedBlock !== state.pinnedBlock) patch.pinnedBlock = pinnedBlock;
    if (state.pinned === null && state.sources.status === 'ready') {
      const pinned = pinnedProjectPack(doc, loadedPackData);
      if (pinned !== null) {
        patch.pinned = pinned;
        patch.rows = state.sources.entries.flatMap((entry) =>
          entry.result === null
            ? []
            : initialRows(entry.result, pinned).map((row) =>
                edited.has(row.key) ? (state.rows.find((old) => old.key === row.key) ?? row) : row,
              ),
        );
      }
    }
    if (Object.keys(patch).length > 0) store.setState(patch);
  };
  const projectUrl = `${base}/projects/${encodeURIComponent(projectId)}`;
  const sourceUrl = (name: string) => `${projectUrl}/sources/${encodeURIComponent(name)}`;

  const discover = async (name: string): Promise<SourceEntry> => {
    const answer = await pool.request(`${sourceUrl(name)}/discover`);
    const result = answer.ok ? parseSourceResult(answer.body) : null;
    return result === null
      ? { name, result: null, error: discoverFailedText(answer.status) }
      : { name, result, error: null };
  };

  /** Puts `entry` in place of the source with its name (or last), and its rows likewise. */
  const putSource = (entry: SourceEntry): void => {
    bumpRevision(entry.name);
    for (const key of [...edited]) {
      if ((JSON.parse(key) as string[])[0] === entry.name) edited.delete(key);
    }
    store.setState((state) => {
      const entries = state.sources.entries.some((old) => old.name === entry.name)
        ? state.sources.entries.map((old) => (old.name === entry.name ? entry : old))
        : [...state.sources.entries, entry];
      const rows = state.rows.filter((row) => row.source !== entry.name);
      if (entry.result !== null) rows.push(...initialRows(entry.result, state.pinned));
      return { sources: { ...state.sources, entries }, rows };
    });
  };

  type BuildEnd =
    | { kind: 'succeeded'; ref: PackRef; dependencies: Record<string, string> }
    | { kind: 'failed'; text: string; log: string | null }
    | { kind: 'changed' }
    | { kind: 'stale' };

  /** POST the build, then poll it; how it ended. */
  const runBuild = async (
    body: BuildRequestBody,
    started: number,
  ): Promise<Exclude<BuildEnd, { kind: 'changed' }>> => {
    const stale = () => started !== generation;
    const posted = await pool.request(`${projectUrl}/pack/builds`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (stale()) return { kind: 'stale' };
    if (disabledAnswer(posted)) return { kind: 'failed', text: BUILDS_DISABLED_TEXT, log: null };
    if (posted.status === 400 || posted.status === 413) {
      const text = buildRequestErrorText(posted) ?? requestFailedText(posted.status);
      return { kind: 'failed', text, log: null };
    }
    const answer = posted.body;
    if (posted.status === 200 && isRecord(answer) && answer['state'] === 'succeeded') {
      const ref = refOf(answer);
      if (ref !== undefined) return { kind: 'succeeded', ref, dependencies: {} };
    }
    if (posted.status !== 202 || !isRecord(answer) || typeof answer['jobId'] !== 'string') {
      return { kind: 'failed', text: requestFailedText(posted.status), log: null };
    }
    const end = await pollBuild({ pool, base, jobId: answer['jobId'], now, stale });
    switch (end.kind) {
      case 'succeeded':
        return end;
      case 'failed':
        return { kind: 'failed', text: buildFailedText(end.code, end.message), log: end.log };
      case 'error':
        return { kind: 'failed', text: end.text, log: null };
      case 'disabled':
        return { kind: 'failed', text: BUILDS_DISABLED_TEXT, log: null };
      case 'stale':
        return end;
    }
  };

  /** The checked rows as a request, or null (nothing sent) while blocked or building. */
  const ready = (): BuildRequestBody | null => {
    const { rows, pinned, pinnedBlock, build } = store.getState();
    if (build.status === 'building') return null;
    if (pinnedBlock !== null) return null;
    if (submitBlock(rows, pinned, projectUsageCounts(editor.getState().doc)) !== null) return null;
    return buildRequestBody(rows);
  };

  /**
   * Builds `body` and records how it went; the end, for register. A source
   * uploaded again while it built makes the result 'changed': not kept, not shown.
   */
  const build = async (body: BuildRequestBody, started: number): Promise<BuildEnd> => {
    // The rows the body was made from, for the preview's props.
    const { rows } = store.getState();
    const key = buildKey(body);
    store.setState({ build: { status: 'building' }, notice: null });
    const end = await runBuild(body, started);
    if (end.kind === 'stale') return end;
    if (buildKey(body) !== key) {
      store.setState({ build: { status: 'idle' }, notice: SOURCE_CHANGED_TEXT });
      return { kind: 'changed' };
    }
    store.setState({
      build:
        end.kind === 'succeeded'
          ? {
              status: 'succeeded',
              key,
              body,
              ref: end.ref,
              dependencies: end.dependencies,
              preview: previewDocument(rows, body, end.ref),
            }
          : { status: 'failed', text: end.text, log: end.log },
    });
    return end;
  };

  const controller: RegisterController = {
    store,

    async loadSources() {
      const started = generation;
      store.setState((state) => ({
        sources: { ...state.sources, status: 'loading', message: null },
      }));
      const listed = await pool.request(`${projectUrl}/sources`);
      if (started !== generation) return;
      const names = listed.ok ? parseSourceList(listed.body) : null;
      if (names === null) {
        store.setState((state) => ({
          sources: {
            ...state.sources,
            status: 'failed',
            message: listSourcesFailedText(listed.status),
          },
        }));
        return;
      }
      const entries = await Promise.all(names.map(discover));
      if (started !== generation) return;
      for (const entry of entries) bumpRevision(entry.name);
      edited.clear();
      const pinned = pinnedProjectPack(
        editor.getState().doc,
        canvasStore.getState().loadedPackData,
      );
      store.setState({
        sources: { status: 'ready', message: null, entries },
        pinned,
        rows: entries.flatMap((entry) =>
          entry.result === null ? [] : initialRows(entry.result, pinned),
        ),
      });
      syncPinned();
    },

    async upload(name, file) {
      if (store.getState().upload.busy) return false;
      const started = generation;
      store.setState({ upload: { busy: true, error: null } });
      const answer = await pool.request(
        sourceUrl(name),
        { method: 'POST', headers: { 'content-type': 'application/zip' }, body: file },
        UPLOAD_TIMEOUT_MS,
      );
      if (started !== generation) return false;
      const result = answer.ok ? parseSourceResult(answer.body) : null;
      if (result === null) {
        store.setState({ upload: { busy: false, error: uploadErrorText(answer) } });
        return false;
      }
      store.setState({ upload: { busy: false, error: null } });
      putSource({ name: result.name, result, error: null });
      // The old preview and package list were built from what is no longer stored.
      if (store.getState().build.status !== 'building')
        store.setState({ build: { status: 'idle' } });
      return true;
    },

    setRow(key, patch) {
      const { rows, pinned } = store.getState();
      const row = rows.find((candidate) => candidate.key === key);
      if (row === undefined) return;
      if (
        patch.checked === false &&
        rowUsage(row, pinned, projectUsageCounts(editor.getState().doc)) > 0
      ) {
        return;
      }
      edited.add(key);
      store.setState({
        rows: rows.map((candidate) =>
          candidate.key === key ? { ...candidate, ...patch } : candidate,
        ),
        notice: null,
      });
    },

    async preview() {
      const body = ready();
      if (body === null) return;
      await build(body, generation);
    },

    async register() {
      const body = ready();
      if (body === null) return 'blocked';
      const started = generation;
      const key = buildKey(body);
      const done = store.getState().build;
      let ref: PackRef;
      if (done.status === 'succeeded' && done.key === key) {
        ref = done.ref;
      } else {
        const end = await build(body, started);
        if (end.kind === 'stale') return 'stale';
        if (end.kind === 'changed') return 'changed';
        if (end.kind === 'failed') return 'failed';
        ref = end.ref;
      }
      if (started !== generation) return 'stale';
      if (editor.getState().doc.packs?.[PROJECT_PACK_ID]?.version === ref.version) {
        store.setState({ notice: UNCHANGED_TEXT });
        return 'unchanged';
      }
      await noTransaction(editor);
      if (started !== generation) return 'stale';
      // A source uploaded again while the edit finished: `ref` is of the old contents.
      if (buildKey(body) !== key) {
        store.setState({ build: { status: 'idle' }, notice: SOURCE_CHANGED_TEXT });
        return 'changed';
      }
      // Another version is pinned: show what it changes before pinning (T4.8).
      if (editor.getState().doc.packs?.[PROJECT_PACK_ID] !== undefined) {
        const before = canvasStore
          .getState()
          .loadedPackData.find((data) => data.id === PROJECT_PACK_ID);
        // pinnedBlock keeps 등록 off until it loads; the pack may have been re-pinned since.
        if (before === undefined) {
          store.setState({ notice: PINNED_LOADING_TEXT });
          return 'blocked';
        }
        const fetched = await fetchPackData(PROJECT_PACK_ID, ref, packFetch);
        if (started !== generation) return 'stale';
        if (!fetched.ok) {
          store.setState({ notice: pinFailedText(fetched.reason) });
          return 'failed';
        }
        const plan = planUpgrade({
          id: PROJECT_PACK_ID,
          label: PROJECT_PACK_NAME,
          ref,
          before,
          after: fetched.data,
        });
        store.setState({ upgrade: { plan, busy: false, failure: null } });
        return 'upgrade';
      }
      const result = editor
        .getState()
        .dispatch({ t: 'setPack', id: PROJECT_PACK_ID, ref }, { label: REGISTER_LABEL });
      if (result.ok) return 'pinned';
      const reason = typeof result.error === 'string' ? result.error : result.error.message;
      store.setState({ notice: pinFailedText(reason) });
      return 'failed';
    },

    async confirmUpgrade() {
      const open = store.getState().upgrade;
      if (open === null || open.busy) return 'failed';
      const started = generation;
      store.setState({ upgrade: { ...open, busy: true, failure: null } });
      // The 컴포넌트 등록 label, not the 팩 업그레이드 one: this is still a registration.
      const result = await dispatchUpgrade(editor, open.plan, REGISTER_LABEL);
      if (started !== generation) return 'stale';
      if (result.ok) {
        store.setState({ upgrade: null });
        return 'pinned';
      }
      const failure =
        'blocked' in result ? removedBlockText(result.blocked) : pinFailedText(result.reason);
      store.setState({ upgrade: { plan: open.plan, busy: false, failure } });
      return 'failed';
    },

    cancelUpgrade() {
      store.setState({ upgrade: null });
    },

    start() {
      if (stopListening !== null) return;
      const stops = [
        onDocumentReplaced(editor, () => {
          generation += 1;
          pool.stopAll();
          // Its plan names the old document's nodes.
          store.setState({ upgrade: null });
        }),
        editor.subscribe(syncPinned),
        canvasStore.subscribe(syncPinned),
      ];
      stopListening = () => {
        for (const stop of stops) stop();
      };
      syncPinned();
      void controller.loadSources();
    },

    dispose() {
      generation += 1;
      pool.stopAll();
      stopListening?.();
      stopListening = null;
    },
  };
  return controller;
}
