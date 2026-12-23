// The editor's side of the canvas runtime iframe: sends it the document and
// every change, and keeps what it reports in the canvas store.
import {
  describeIssue,
  INVALID_LOAD_CODE,
  message,
  runtimeMessageSchema,
  type EditorMessageBody,
  type PackFiles,
  type RuntimeMessage,
} from '@linkly/canvas-runtime/protocol';
import type { CanvasDocument, InteractionState, NodeId, PackRef } from '@linkly/ir';
import type { ComponentPack } from '@linkly/registry';
import { surfaceRootId, type EditorStore } from '../store';
import {
  initialCanvasState,
  type CanvasStore,
  type PackLoadState,
  type RuntimeFailure,
} from './canvasStore';
import {
  fetchPackFiles,
  PACK_FAILURE_REASON,
  STOPPED_PACK_REASON,
  type FetchedPack,
  type PackFetch,
} from './packFiles';

export const READY_TIMEOUT_MS = 5000;
export const HIT_TEST_TIMEOUT_MS = 500;

export interface RuntimeBridgeOptions {
  iframe: HTMLIFrameElement;
  /** The one-time value in this iframe's URL; runtime messages without it are dropped. */
  nonce: string;
  store: EditorStore;
  canvasStore: CanvasStore;
  /** After this long without `ready`, the status becomes 'failed'. */
  readyTimeoutMs?: number;
  /** After this long without `hit`, hitTest resolves to []. */
  hitTestTimeoutMs?: number;
  /** The runtime ended an in-place text edit (see startTextEdit). */
  onTextEditEnd?: (end: TextEditEnd) => void;
  /**
   * The primary selection, read when the store's interactionState changes: the
   * canvas previews that state on this node. The store resets the state when
   * the primary selection changes, so reading it then is enough.
   */
  selectedId?: () => NodeId | undefined;
  /** Fetches pinned packs' files from the editor's origin. Default: the window's fetch. */
  fetchPack?: PackFetch;
}

export interface TextEditEnd {
  id: NodeId;
  text: string;
  /** False: cancelled, or the node went away. */
  committed: boolean;
}

export interface RuntimeBridge {
  /** Node ids under (x, y) in iframe coordinates, innermost first; [] if no answer comes. */
  hitTest(x: number, y: number): Promise<NodeId[]>;
  /** Asks the runtime to edit the node's text in place; false when it is not ready. */
  startTextEdit(id: NodeId): boolean;
  /** Ends the current text edit without keeping it. */
  cancelTextEdit(): void;
  dispose(): void;
}

/**
 * A sandboxed iframe without allow-same-origin has an opaque origin, which
 * postMessage reports as the string 'null'.
 */
const RUNTIME_ORIGIN = 'null';

/** The same pinned build: version, adapter and hashes. */
const sameBuild = (a: PackRef, b: PackRef): boolean =>
  a.version === b.version &&
  a.adapter === b.adapter &&
  a.sha256 === b.sha256 &&
  a.cssSha256 === b.cssSha256;

export function createRuntimeBridge({
  iframe,
  nonce,
  store,
  canvasStore,
  readyTimeoutMs = READY_TIMEOUT_MS,
  hitTestTimeoutMs = HIT_TEST_TIMEOUT_MS,
  onTextEditEnd,
  selectedId,
  fetchPack,
}: RuntimeBridgeOptions): RuntimeBridge {
  const win = iframe.ownerDocument.defaultView ?? window;
  const getPack: PackFetch = fetchPack ?? ((url) => win.fetch(url));
  let ready = false;
  /** After a failure other than a timeout this iframe gets and reads nothing more. */
  let stopped = false;
  let frameLoads = 0;
  /** Counts loads; rects measured after an older one are dropped. */
  let loadId = 0;
  /** The document the runtime has, as far as the editor knows. */
  let sentDoc: CanvasDocument | null = null;
  let sentRoot: NodeId | null = null;
  let nextRequestId = 0;
  const pendingHits = new Map<number, (nodeIds: NodeId[]) => void>();
  /** The state preview the runtime has (none when it starts). */
  let sentForce: { id: NodeId; state: InteractionState } | null = null;
  /** The variant preview the runtime has, as JSON ('null' when it starts: the base style). */
  let sentPreview = 'null';
  /** The doc.packs the runtime was last brought in line with; `packsSynced` false: none yet. */
  let packsSynced = false;
  let syncedPacks: CanvasDocument['packs'];
  /** Counts pack syncs; files fetched for an older one are dropped. */
  let packSync = 0;
  /** The runtime may hold packs (a non-empty loadPacks went out since the last empty one). */
  let runtimeHasPacks = false;
  /** Pack id → the pinned build and its pack.json, of the packs the last loadPacks sent. */
  let sentPackData = new Map<string, { ref: PackRef; data: unknown }>();
  /** Fetches by pinned build, so re-pinning another pack does not fetch this one again. */
  const fetchedPacks = new Map<string, Promise<FetchedPack>>();

  canvasStore.setState(initialCanvasState());

  const post = (body: EditorMessageBody): void => {
    if (stopped) return;
    // The runtime's origin is opaque ('null'), and no targetOrigin can name an
    // opaque origin: '*' is the only value that reaches it. What goes out is the
    // document the iframe exists to draw, and only this iframe's window gets it.
    iframe.contentWindow?.postMessage(message(body), '*');
  };

  const load = (): void => {
    const { doc, docVersion, surface } = store.getState();
    sentDoc = doc;
    sentRoot = surfaceRootId(doc, surface);
    loadId += 1;
    // The old rects describe a document the runtime is about to replace.
    canvasStore.setState({ rects: {}, rectsVersion: 0 });
    post({ type: 'load', doc, rootId: sentRoot, docVersion, loadId });
  };

  /** Tells the runtime which node to draw in which state, once per change. */
  const syncForce = (): void => {
    const state = store.getState().interactionState;
    const id = state === null ? undefined : selectedId?.();
    const next = state === null || id === undefined ? null : { id, state };
    if (next?.id === sentForce?.id && next?.state === sentForce?.state) return;
    sentForce = next;
    post({ type: 'forceState', id: next?.id ?? null, state: next?.state ?? null });
  };

  /**
   * Tells the runtime which variant of the shown original to draw, once per
   * change: the store's variantTarget on a component surface (an axis it
   * leaves out is drawn in its default), null (the base style) on a page.
   */
  const syncPreview = (): void => {
    const { surface, variantTarget } = store.getState();
    const choice = surface.kind === 'component' ? variantTarget : null;
    const json = JSON.stringify(choice);
    if (json === sentPreview) return;
    sentPreview = json;
    post({ type: 'previewVariant', choice: choice === null ? null : { ...choice } });
  };

  const fetchPinned = (id: string, ref: PackRef): Promise<FetchedPack> => {
    const key = JSON.stringify([id, ref.version, ref.adapter, ref.sha256, ref.cssSha256 ?? '']);
    let pending = fetchedPacks.get(key);
    if (pending === undefined) {
      pending = fetchPackFiles(id, ref, getPack).then((result) => {
        // A failed fetch is tried again by the next sync.
        if (!result.ok) fetchedPacks.delete(key);
        return result;
      });
      fetchedPacks.set(key, pending);
    }
    return pending;
  };

  /** Drops the fetched files of pack `id`, so the next sync fetches them again. */
  const forgetFetched = (id: string): void => {
    for (const key of [...fetchedPacks.keys()]) {
      if ((JSON.parse(key) as string[])[0] === id) fetchedPacks.delete(key);
    }
  };

  /**
   * Brings the runtime's packs in line with doc.packs, once per new packs
   * object: fetches every pinned pack's files and sends the whole set in one
   * loadPacks. No packs: nothing is fetched or sent, except one empty
   * loadPacks when the runtime may still hold some.
   */
  const syncPacks = (): void => {
    const packs = store.getState().doc.packs;
    if (packsSynced && packs === syncedPacks) return;
    const previous = packsSynced ? syncedPacks : undefined;
    packsSynced = true;
    syncedPacks = packs;
    const sync = ++packSync;
    const entries = Object.entries(packs ?? {});
    if (entries.length === 0) {
      fetchedPacks.clear();
      sentPackData = new Map();
      canvasStore.setState({ packs: {}, loadedPackData: [] });
      if (runtimeHasPacks) {
        runtimeHasPacks = false;
        post({ type: 'loadPacks', packs: [] });
      }
      return;
    }
    // A pack pinned at another build (an upgrade) leaves the loaded data until the
    // new build loads: the old pack.json must not pass for the new version.
    const repinned = new Set(
      entries.flatMap(([id, ref]) => {
        const old =
          previous !== undefined && Object.hasOwn(previous, id) ? previous[id] : undefined;
        return old !== undefined && !sameBuild(old, ref) ? [id] : [];
      }),
    );
    canvasStore.setState((state) => ({
      packs: Object.fromEntries(entries.map(([id]) => [id, { state: 'loading' as const }])),
      ...(repinned.size > 0 && {
        loadedPackData: state.loadedPackData.filter((data) => !repinned.has(data.id)),
      }),
    }));
    void Promise.all(entries.map(([id, ref]) => fetchPinned(id, ref))).then((results) => {
      if (sync !== packSync || stopped) return;
      const files: PackFiles[] = [];
      const states: Record<string, PackLoadState> = {};
      results.forEach((result, index) => {
        const id = (entries[index] as [string, PackRef])[0];
        if (result.ok) {
          files.push(result.files);
          states[id] = { state: 'loading' };
        } else {
          states[id] = { state: 'failed', message: result.reason };
        }
      });
      sentPackData = new Map(files.map(({ id, ref, data }) => [id, { ref, data }]));
      runtimeHasPacks = files.length > 0;
      post({ type: 'loadPacks', packs: files });
      canvasStore.setState({ packs: states });
    });
  };

  const readyTimer = win.setTimeout(() => {
    if (!ready) canvasStore.setState({ status: 'failed', failure: 'timeout' });
  }, readyTimeoutMs);

  const resolvePendingHits = (): void => {
    for (const finish of [...pendingHits.values()]) finish([]);
  };

  /** Gives up on this iframe: nothing is sent to it or read from it again. */
  const stop = (failure: RuntimeFailure): void => {
    stopped = true;
    ready = false;
    win.clearTimeout(readyTimer);
    resolvePendingHits();
    // Nothing answers a stopped frame: a pack still loading would stay loading
    // and keep the code panel and the zip waiting for good.
    canvasStore.setState((state) => ({
      status: 'failed',
      failure,
      packs: Object.fromEntries(
        Object.entries(state.packs).map(([id, pack]) => [
          id,
          pack.state === 'loading' ? { state: 'failed', message: STOPPED_PACK_REASON } : pack,
        ]),
      ),
    }));
  };

  // The runtime page loads once. Another load means the frame went to a new
  // page (a link, a script setting location): whatever is there now shares the
  // window and the 'null' origin, so it must not get the document.
  const onFrameLoad = (): void => {
    frameLoads += 1;
    if (frameLoads > 1 && !stopped) stop('navigated');
  };
  iframe.addEventListener('load', onFrameLoad);

  const handle = (msg: RuntimeMessage): void => {
    switch (msg.type) {
      case 'ready':
        ready = true;
        win.clearTimeout(readyTimer);
        canvasStore.setState({ status: 'ready', failure: null, palette: msg.palette });
        load();
        // A runtime that (re)starts has no preview, whatever went to the one before.
        sentForce = null;
        syncForce();
        sentPreview = 'null';
        syncPreview();
        // A runtime that (re)starts has only ui-kit.
        packsSynced = false;
        runtimeHasPacks = false;
        syncPacks();
        return;
      case 'packsLoaded': {
        for (const failure of msg.failed) {
          console.warn(
            `[canvas] pack ${failure.id} not loaded (${failure.code}): ${failure.message}`,
          );
          // The bytes that came may be broken on the way: fetch them again next time.
          if (failure.code === 'HASH_MISMATCH') forgetFetched(failure.id);
        }
        canvasStore.setState((state) => {
          const packs = { ...state.packs };
          // Only the packs the document pins now; an answer about another set changes nothing else.
          for (const id of msg.loaded) {
            if (Object.hasOwn(packs, id)) packs[id] = { state: 'loaded' };
          }
          for (const { id, code } of msg.failed) {
            if (Object.hasOwn(packs, id)) {
              packs[id] = { state: 'failed', message: PACK_FAILURE_REASON[code] };
            }
          }
          // Only data of the build the document pins now: an answer to an older
          // loadPacks may come after a re-pin.
          const pinned = store.getState().doc.packs ?? {};
          const loadedPackData = Object.entries(packs).flatMap(([id, pack]) => {
            const sent = sentPackData.get(id);
            const ref = Object.hasOwn(pinned, id) ? pinned[id] : undefined;
            return pack.state === 'loaded' &&
              sent !== undefined &&
              ref !== undefined &&
              sameBuild(sent.ref, ref)
              ? [sent.data as ComponentPack<null>]
              : [];
          });
          return { packs, palette: msg.palette, loadedPackData };
        });
        return;
      }
      case 'needLoad':
        if (ready) load();
        return;
      case 'rects':
        if (msg.loadId !== loadId) return;
        canvasStore.setState((state) => {
          let rects = msg.rects;
          if (!msg.full) {
            const merged = { ...state.rects, ...msg.rects };
            for (const id of msg.removed) delete merged[id];
            rects = merged;
          }
          return { rects, rectsVersion: msg.docVersion, contentHeight: msg.contentHeight };
        });
        return;
      case 'hit':
        pendingHits.get(msg.requestId)?.(msg.nodeIds);
        return;
      case 'textEditEnd':
        onTextEditEnd?.({ id: msg.id, text: msg.text, committed: msg.committed });
        return;
      case 'error': {
        const { scope, message: text } = msg;
        console.warn(`[canvas] runtime reported a ${scope} error: ${text}`);
        canvasStore.setState({
          lastError: {
            scope,
            message: text,
            ...(msg.nodeId !== undefined && { nodeId: msg.nodeId }),
            ...(msg.code !== undefined && { code: msg.code }),
          },
        });
        // The runtime kept the previous document (or none): the canvas is wrong.
        if (scope === 'message' && msg.code === INVALID_LOAD_CODE) stop('rejectedLoad');
        return;
      }
    }
  };

  const onMessage = (event: MessageEvent): void => {
    if (stopped) return;
    // Only our iframe, and only while it has no origin of its own: any other
    // window, or a page with a real origin, is not the runtime.
    if (event.source !== iframe.contentWindow || event.origin !== RUNTIME_ORIGIN) return;
    const parsed = runtimeMessageSchema.safeParse(event.data);
    if (!parsed.success) {
      console.warn(
        `[canvas] ignored a runtime message that is not in the protocol: ${describeIssue(parsed.error)}`,
      );
      return;
    }
    // A sandboxed page the frame was navigated to also has origin 'null', but
    // not the nonce this iframe's URL carried.
    if (parsed.data.nonce !== nonce) return;
    handle(parsed.data);
  };
  win.addEventListener('message', onMessage);

  /** Tells the runtime the root to draw, once per change: the page's or the edited component's. */
  const syncRoot = (): void => {
    const { doc, surface } = store.getState();
    const root = surfaceRootId(doc, surface);
    if (root === sentRoot) return;
    sentRoot = root;
    post({ type: 'setRoot', rootId: root });
  };

  const stopOps = store.getState().subscribeOps((event) => {
    // 'commit' repeats ops that already went out one by one as 'dispatch'.
    if (!ready || event.source === 'commit') return;
    post({ type: 'applyOps', ops: event.ops, docVersion: event.docVersion });
    sentDoc = store.getState().doc;
    syncRoot();
    syncPreview();
  });

  const stopStore = store.subscribe((state, previous) => {
    if (!ready) return;
    // A loaded document or a setPack: the runtime's packs follow doc.packs.
    syncPacks();
    if (state.interactionState !== previous.interactionState) syncForce();
    // loadDocument (open, reload after a conflict) and showing or leaving a past
    // version replace the doc without an op event and reset docVersion to 0:
    // send the new one whole.
    if (state.docVersion === 0 && state.doc !== sentDoc) {
      load();
      syncPreview();
      return;
    }
    // Another surface over the doc the runtime has (setSurface, an undo that
    // changes nothing). When ops changed the doc too, their event comes right
    // after this and sends the root after them, so the runtime has the nodes first.
    if (state.surface !== previous.surface && state.doc === sentDoc) syncRoot();
    // Likewise the preview: after the ops that renamed or removed what it names.
    if (state.doc === sentDoc) syncPreview();
  });

  return {
    hitTest(x, y) {
      if (!ready) return Promise.resolve([]);
      const requestId = nextRequestId++;
      return new Promise((resolve) => {
        const timer = win.setTimeout(() => finish([]), hitTestTimeoutMs);
        function finish(nodeIds: NodeId[]) {
          win.clearTimeout(timer);
          pendingHits.delete(requestId);
          resolve(nodeIds);
        }
        pendingHits.set(requestId, finish);
        post({ type: 'hitTest', requestId, x, y });
      });
    },
    startTextEdit(id) {
      if (!ready || stopped) return false;
      // The edit focuses its field inside the frame; a frame the user never
      // clicked (clicks land on the overlay) may not take focus by itself.
      iframe.focus();
      post({ type: 'startTextEdit', id });
      return true;
    },
    cancelTextEdit() {
      if (ready) post({ type: 'cancelTextEdit' });
    },
    dispose() {
      // A pack fetch still running must not send loadPacks or change the store afterwards.
      packSync += 1;
      win.clearTimeout(readyTimer);
      win.removeEventListener('message', onMessage);
      iframe.removeEventListener('load', onFrameLoad);
      stopOps();
      stopStore();
      resolvePendingHits();
    },
  };
}
