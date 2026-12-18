// "컴포넌트 등록"'s requests and state: the project's sources and what was
// discovered in them, uploads, pack builds (미리보기) and pinning the built
// `project` pack (등록) with one setPack op dispatched like any edit (undo,
// autosave). One controller per opened dialog; dispose() stops everything.
import type { CanvasDocument, PackRef } from '@linkly/ir';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { canvasStore as defaultCanvasStore, type CanvasStore } from '../canvas/canvasStore';
import { PROJECT_PACK_ID } from '../palette/paletteSource';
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

export const REGISTER_LABEL = '컴포넌트 등록';
export const UNCHANGED_TEXT = '바뀐 것이 없습니다';
export const listSourcesFailedText = (status: Parameters<typeof statusText>[0]): string =>
  `소스 목록을 불러오지 못했습니다(${statusText(status)})`;
export const discoverFailedText = (status: Parameters<typeof statusText>[0]): string =>
  `소스를 읽지 못했습니다(${statusText(status)})`;
export const pinFailedText = (reason: string): string => `팩을 고정하지 못했습니다: ${reason}`;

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
      /** The request body as JSON: a later request with the same JSON reuses `ref`. */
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
  upload: { busy: boolean; error: string | null };
  build: BuildState;
  /** A message under 등록: 바뀐 것이 없습니다, or why the pin was refused. */
  notice: string | null;
}

/** The fields of a row the user edits. */
export type RowPatch = Partial<
  Pick<RowInput, 'checked' | 'label' | 'category' | 'width' | 'height' | 'exposed'>
>;

/** pinned: the op went out. unchanged: the same version is pinned. stale: the project changed. */
export type RegisterOutcome = 'pinned' | 'unchanged' | 'blocked' | 'failed' | 'stale';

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
  /** Builds when no matching preview did, then pins the result. Never rejects. */
  register(): Promise<RegisterOutcome>;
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
  base?: string;
  timers?: PackAdderTimers;
  now?: () => number;
}

export function createRegisterController({
  editor,
  projectId,
  fetch,
  canvasStore = defaultCanvasStore,
  base = PACK_API_BASE,
  timers = defaultTimers,
  now = () => Date.now(),
}: CreateRegisterControllerOptions): RegisterController {
  const store = createStore<RegisterState>()(() => ({
    sources: { status: 'loading', message: null, entries: [] },
    rows: [],
    pinned: null,
    upload: { busy: false, error: null },
    build: { status: 'idle' },
    notice: null,
  }));
  const pool = createRequestPool(fetch, timers);
  /** +1 when the editor loads another document and on dispose: work started before is dropped. */
  let generation = 0;
  let stopEditor: (() => void) | null = null;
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
    | { kind: 'stale' };

  /** POST the build, then poll it; how it ended. */
  const runBuild = async (body: BuildRequestBody, started: number): Promise<BuildEnd> => {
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
    const { rows, pinned, build } = store.getState();
    if (build.status === 'building') return null;
    if (submitBlock(rows, pinned, projectUsageCounts(editor.getState().doc)) !== null) return null;
    return buildRequestBody(rows);
  };

  /** Builds `body` and records how it went; the end, for register. */
  const build = async (body: BuildRequestBody, started: number): Promise<BuildEnd> => {
    // The rows the body was made from, for the preview's props.
    const { rows } = store.getState();
    store.setState({ build: { status: 'building' }, notice: null });
    const end = await runBuild(body, started);
    if (end.kind === 'stale') return end;
    store.setState({
      build:
        end.kind === 'succeeded'
          ? {
              status: 'succeeded',
              key: JSON.stringify(body),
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
      const key = JSON.stringify(body);
      const done = store.getState().build;
      let ref: PackRef;
      if (done.status === 'succeeded' && done.key === key) {
        ref = done.ref;
      } else {
        const end = await build(body, started);
        if (end.kind === 'stale') return 'stale';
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
      const result = editor
        .getState()
        .dispatch({ t: 'setPack', id: PROJECT_PACK_ID, ref }, { label: REGISTER_LABEL });
      if (result.ok) return 'pinned';
      const reason = typeof result.error === 'string' ? result.error : result.error.message;
      store.setState({ notice: pinFailedText(reason) });
      return 'failed';
    },

    start() {
      if (stopEditor !== null) return;
      stopEditor = onDocumentReplaced(editor, () => {
        generation += 1;
        pool.stopAll();
      });
      void controller.loadSources();
    },

    dispose() {
      generation += 1;
      pool.stopAll();
      stopEditor?.();
      stopEditor = null;
    },
  };
  return controller;
}
